import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ClockWindow, type Monitor } from "./ClockWindow";
import { PointerMotion } from "./PointerMotion";

interface Point
{
    x: number;
    y: number;
}

// Moving the clock with the mouse.
//
// Layer-shell mode: the clock surface is only as large as the clock, and moving it is not smooth
// (KWin applies margin changes in batches ~200 ms late). So while dragging, the ghosts draw the
// clock: click-through full-screen windows, one per output, created on the first move and gone
// again some time after the last drag. The clock's own surface stays where it is, invisible, and
// keeps the pointer; it is moved once on release, while the copy still covers for it.
//
// New ghosts need a moment until they draw. The clock stays visible at its old place until then.
//
// While dragging, the clock is drawn on every frame at the position PointerMotion expects for
// that frame. Drawing only on pointer moves dropped every fifth frame or so, since WebKitGTK
// delivers them in bunches (measured: ~50 instead of 60 frames per second). WebKitGTK draws at
// most 60 frames per second, also on faster monitors.
//
// X11/Windows/macOS: the window is as large as the clock and startDragging moves it.
export class ClockDragController
{
    // A press that moves less is a click and starts no ghosts.
    private static readonly DRAG_THRESHOLD = 3;
    // Well below the safety timeout in ghost.rs.
    private static readonly KEEP_ALIVE_MS = 10_000;
    // Time for the ghosts to draw their emptied page before they are hidden.
    private static readonly GHOST_CLEAR_MS = 100;

    private readonly element: HTMLElement;
    private mode = "native";
    // Output-LOCAL position of the clock; `monitorId` says which output.
    private position: Point = { x: 0, y: 0 };
    private monitors: Monitor[] = [];
    private monitorId: string | null = null;
    // Cleanup of the running drag by pointerId.
    private readonly activeDrags = new Map<number, () => void>();
    private readonly pointerDownListener = (event: PointerEvent) =>
    {
        void this.handlePointerDown(event);
    };

    constructor(element: HTMLElement)
    {
        this.element = element;
    }

    start(): void
    {
        this.element.addEventListener("pointerdown", this.pointerDownListener);

        ClockWindow.overlayState
            .then(async (state) =>
            {
                this.mode = state.mode;
                this.monitorId = state.monitor;
                if (state.mode !== "layer-shell")
                {
                    return;
                }

                this.monitors = await ClockWindow.fetchMonitors();
                this.reportMonitorSize();
                const safe = this.rescuePosition(this.currentMonitor(), state.margin_x, state.margin_y);
                this.position = safe;
                await ClockWindow.placeClock(safe.x, safe.y);

                // A stored value that was off is written back corrected at once, otherwise the
                // next start would pick up the same unusable value again.
                if (safe.x !== state.margin_x || safe.y !== state.margin_y)
                {
                    console.warn(`fliq: position ${state.margin_x}/${state.margin_y} was outside the monitor, corrected to ${safe.x}/${safe.y}`);
                    this.persistPlacement(safe.x, safe.y);
                }
            })
            .catch(() =>
            {
                // Builds without the command stay at "native".
            })
            .finally(() =>
            {
                // Shown only now; before, the clock would flash in the top left corner.
                const wrapper = ClockWindow.wrapper();
                if (wrapper)
                {
                    wrapper.style.visibility = "visible";
                }
            });
    }

    dispose(): void
    {
        this.element.removeEventListener("pointerdown", this.pointerDownListener);
        Array.from(this.activeDrags.values()).forEach((cleanup) => cleanup());
    }

    // The output a global point lies on. `undefined` in a gap between screens (layouts do not
    // have to be gapless).
    private monitorAt(globalX: number, globalY: number): Monitor | undefined
    {
        return this.monitors.find((monitor) =>
            globalX >= monitor.x && globalX < monitor.x + monitor.w
            && globalY >= monitor.y && globalY < monitor.y + monitor.h);
    }

    private currentMonitor(): Monitor | undefined
    {
        return this.monitors.find((monitor) => monitor.id === this.monitorId);
    }

    private reportMonitorSize(): void
    {
        const monitor = this.currentMonitor();
        if (monitor)
        {
            ClockWindow.monitorSize = { width: monitor.w, height: monitor.h };
        }
    }

    private ghostLabel(monitor: Monitor): string
    {
        return `ghost-${this.monitors.indexOf(monitor)}`;
    }

    // Keeps the whole clock on its monitor. Applied on release, not while dragging, where it may
    // reach across a monitor border.
    private clampToMonitor(monitor: Monitor, x: number, y: number): Point
    {
        const { width, height } = ClockWindow.clockSize();
        return {
            x: Math.round(Math.min(Math.max(0, monitor.w - width), Math.max(0, x))),
            y: Math.round(Math.min(Math.max(0, monitor.h - height), Math.max(0, y))),
        };
    }

    // On load a deliberately WEAKER rule than on release: only what lies completely outside, and
    // could not be found any more, is corrected. (A stored monitor that is gone is handled by
    // Rust at startup.)
    private rescuePosition(monitor: Monitor | undefined, x: number, y: number): Point
    {
        const bounds = monitor ?? { w: window.screen.width, h: window.screen.height };
        return {
            x: x < 0 || x >= bounds.w ? 40 : x,
            y: y < 0 || y >= bounds.h ? 40 : y,
        };
    }

    private persistPlacement(x: number, y: number): Promise<unknown>
    {
        const request = this.mode === "layer-shell" && this.monitorId
            ? invoke("set_overlay_placement", { monitorId: this.monitorId, x, y })
            : invoke("set_overlay_margin", { x, y, persist: true });
        return request.catch((error) => console.error("Saving the position failed:", error));
    }

    private async handlePointerDown(event: PointerEvent): Promise<void>
    {
        // One drag at a time, the handover after a release included.
        if (event.button !== 0 || this.activeDrags.size > 0)
        {
            return;
        }

        const target = event.currentTarget as HTMLElement;
        const pointerId = event.pointerId;

        // Capture right away, not after the await: from here on `target` gets all pointer
        // events, also outside the click area and on other monitors (Wayland gives the surface
        // an implicit grab while the button is held).
        target.setPointerCapture(pointerId);
        // And from here on the window must not move under the pointer (a closing menu would do that).
        ClockWindow.holdSurface();

        await ClockWindow.overlayState.catch(() => null);

        // Released during the await: nothing set up yet.
        if (!target.hasPointerCapture(pointerId))
        {
            void ClockWindow.releaseSurface();
            return;
        }

        if (this.mode !== "layer-shell")
        {
            target.releasePointerCapture(pointerId);
            void ClockWindow.releaseSurface();
            getCurrentWindow().startDragging();
            return;
        }

        // Fresh per drag, so a monitor plugged in since the start is known. The ghosts are
        // created from the same list (ghost_show), so the indices match.
        this.monitors = await ClockWindow.fetchMonitors();
        if (!target.hasPointerCapture(pointerId))
        {
            void ClockWindow.releaseSurface();
            return;
        }

        this.startLayerShellDrag(target, pointerId, event.screenX, event.screenY);
    }

    private startLayerShellDrag(target: HTMLElement, pointerId: number, startScreenX: number, startScreenY: number): void
    {
        // Computed in GLOBAL coordinates, because only those are continuous across monitor
        // borders. Pointer deltas work for that, since the surface does not move while dragging.
        const home: Monitor = this.currentMonitor()
            ?? { id: "", x: 0, y: 0, w: window.screen.width, h: window.screen.height, scale: 1 };
        const originX = home.x + this.position.x;
        const originY = home.y + this.position.y;
        const { width, height } = ClockWindow.clockSize();

        // Dragging stays within the hull of all monitors; where the clock lands is decided on
        // release.
        const all = this.monitors.length ? this.monitors : [home];
        const minX = Math.min(...all.map((monitor) => monitor.x));
        const minY = Math.min(...all.map((monitor) => monitor.y));
        const maxX = Math.max(...all.map((monitor) => monitor.x + monitor.w)) - width;
        const maxY = Math.max(...all.map((monitor) => monitor.y + monitor.h)) - height;

        // Last real pointer position (clamped); decides where the clock lands on release.
        let globalX = originX;
        let globalY = originY;
        // Position drawn in the current frame, slightly ahead of the real one.
        let drawnX = originX;
        let drawnY = originY;
        const motion = new PointerMotion();
        motion.record(originX, originY, performance.now());
        let frame = 0;
        let moved = false;
        let ghostsShown = false;
        // The copy on the home monitor is on screen; the clock itself is invisible from then on.
        let copyDrawn = false;
        let keptAliveAt = 0;
        let stopListening: Promise<() => void> | null = null;
        // Which ghosts currently show a copy; only those are sent "invisible".
        const ghostVisible = new Map<string, boolean>();

        const paintGhost = (monitor: Monitor, visible: boolean) =>
        {
            const label = this.ghostLabel(monitor);
            if (!visible && !ghostVisible.get(label))
            {
                return;
            }
            ghostVisible.set(label, visible);
            emitTo(label, "ghost-pos", { x: Math.round(drawnX - monitor.x), y: Math.round(drawnY - monitor.y), visible })
                .catch((error) => console.error("ghost-pos failed:", error));
        };

        const paintGhosts = () => this.monitors.forEach((monitor) => paintGhost(monitor,
            drawnX < monitor.x + monitor.w && drawnX + width > monitor.x
            && drawnY < monitor.y + monitor.h && drawnY + height > monitor.y));

        // Runs on every frame until the drag ends.
        const paint = (frameTime: number) =>
        {
            frame = requestAnimationFrame(paint);
            if (!ghostsShown)
            {
                return;
            }
            if (frameTime - keptAliveAt > ClockDragController.KEEP_ALIVE_MS)
            {
                keptAliveAt = frameTime;
                invoke("ghost_keep_alive").catch((error) => console.error("ghost_keep_alive failed:", error));
            }

            const expected = motion.positionAt(frameTime) ?? { x: globalX, y: globalY };
            const nextX = Math.min(maxX, Math.max(minX, expected.x));
            const nextY = Math.min(maxY, Math.max(minY, expected.y));
            const still = Math.round(nextX) === Math.round(drawnX) && Math.round(nextY) === Math.round(drawnY);
            // Pointer held still: nothing to redraw. But a new ghost misses everything sent before
            // its page listens, so it is told on every frame until it answers.
            if (still && copyDrawn)
            {
                return;
            }
            drawnX = nextX;
            drawnY = nextY;
            paintGhosts();
        };

        const beginMoving = () =>
        {
            moved = true;
            stopListening = listen<string>("ghost-drawn", () =>
            {
                if (ghostsShown && !copyDrawn)
                {
                    copyDrawn = true;
                    ClockWindow.setVisible(false);
                }
            });
            // Show all ghosts (each empty, transparent and click-through). Positions only after
            // that, otherwise `ghost_show` would clear a copy that was just set.
            stopListening
                .then(() => invoke("ghost_show"))
                .then(() =>
                {
                    ghostsShown = true;
                    keptAliveAt = performance.now();
                })
                .catch((error) => console.error("ghost_show failed:", error));
            frame = requestAnimationFrame(paint);
        };

        const onMove = (event: PointerEvent) =>
        {
            if (event.pointerId !== pointerId)
            {
                return;
            }
            const deltaX = event.screenX - startScreenX;
            const deltaY = event.screenY - startScreenY;
            if (!moved)
            {
                if (Math.hypot(deltaX, deltaY) < ClockDragController.DRAG_THRESHOLD)
                {
                    return;
                }
                beginMoving();
            }
            const pointerX = originX + deltaX;
            const pointerY = originY + deltaY;
            globalX = Math.min(maxX, Math.max(minX, pointerX));
            globalY = Math.min(maxY, Math.max(minY, pointerY));
            motion.record(pointerX, pointerY, event.timeStamp);
        };

        const detach = () =>
        {
            target.removeEventListener("pointermove", onMove);
            target.removeEventListener("pointerup", onEnd);
            target.removeEventListener("pointercancel", onEnd);
            if (target.hasPointerCapture(pointerId))
            {
                target.releasePointerCapture(pointerId);
            }
            cancelAnimationFrame(frame);
        };

        // Runs on every path that ends the drag. Rust also hides the ghosts after a safety
        // timeout, in case this webview dies first.
        const finish = () =>
        {
            detach();
            ClockWindow.setVisible(true);
            void ClockWindow.releaseSurface();
            if (moved)
            {
                stopListening?.then((stop) => stop()).catch(() => undefined);
                invoke("ghost_hide").catch((error) => console.error("ghost_hide failed:", error));
            }
            this.activeDrags.delete(pointerId);
        };

        const onEnd = async (event: PointerEvent) =>
        {
            if (event.pointerId !== pointerId)
            {
                return;
            }
            detach();
            if (!moved)
            {
                finish();
                return;
            }

            // The target monitor is the one under the middle of the clock.
            const destination = this.monitorAt(globalX + width / 2, globalY + height / 2)
                ?? this.monitorAt(globalX, globalY)
                ?? home;
            const position = this.clampToMonitor(destination, globalX - destination.x, globalY - destination.y);
            this.position = position;
            this.monitorId = destination.id || this.monitorId;
            this.reportMonitorSize();

            // The copy stands exactly at the target while the clock surface is moved there. The
            // clock itself is invisible meanwhile, or it would flash at the old place.
            if (copyDrawn)
            {
                drawnX = destination.x + position.x;
                drawnY = destination.y + position.y;
                paintGhosts();
            }
            ClockWindow.setVisible(false);
            await nextFrames();
            await this.persistPlacement(position.x, position.y);
            const placed = ClockWindow.placeClock(position.x, position.y);
            await ClockWindow.releaseSurface();
            await placed;
            ClockWindow.setVisible(true);
            // So the clock is painted at its new place before the copy goes.
            await nextFrames();
            // Emptied first: KWin fades a closing window out, the copy would show through.
            this.monitors.forEach((monitor) => paintGhost(monitor, false));
            await new Promise((resolve) => setTimeout(resolve, ClockDragController.GHOST_CLEAR_MS));
            finish();
        };

        this.activeDrags.set(pointerId, finish);
        target.addEventListener("pointermove", onMove);
        target.addEventListener("pointerup", onEnd);
        target.addEventListener("pointercancel", onEnd);
    }
}

// Two frames: the first may already be under way, after the second the page is painted.
function nextFrames(): Promise<unknown>
{
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}
