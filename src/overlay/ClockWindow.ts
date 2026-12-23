import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";

export interface OverlayState
{
    mode: string;
    margin_x: number;
    margin_y: number;
    monitor: string | null;
}

// Global geometry of an output, as get_monitors returns it. The index in that list is also the
// index of the matching ghost window.
export interface Monitor
{
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
    scale: number;
}

const CLOCK_SELECTOR = "#flipclock-container";
const CLOCK_WRAPPER_ID = "maindiv";
const CLOCK_MENU_SELECTOR = "#clock-menu";
const SURFACE_ROOT_ID = "root";

// Room around the clock (and the menu) in its layer surface, for glows and shadows.
const SURFACE_MARGIN = 32;

// The clock's own window: overlay mode, click area, size and place.
//
// Layer-shell path: the window is only as large as the clock (plus the open menu), since every
// repaint costs as much as the window is large. The page still works in output-local
// coordinates: clock and menu sit where they are on the monitor, and the root element is shifted
// back by the window's own place (`surfaceOrigin`).
export class ClockWindow
{
    // Asked once per page load. Rejects on Windows/macOS builds without the command.
    static readonly overlayState: Promise<OverlayState> = invoke<OverlayState>("get_overlay_state");

    // Size of the output the clock is on.
    static monitorSize = { width: window.screen.width, height: window.screen.height };

    // Output-local place of the window (layer-shell path; 0/0 elsewhere).
    private static surfaceOrigin = { x: 0, y: 0 };
    // Set while the pointer is down: the window must not move under it.
    private static surfaceHeld = false;
    // Last pointer position the page was told, null before the first.
    private static lastPointer: { x: number; y: number } | null = null;

    static isLayerShell(): Promise<boolean>
    {
        return ClockWindow.overlayState.then((state) => state.mode === "layer-shell", () => false);
    }

    static wrapper(): HTMLElement | null
    {
        return document.getElementById(CLOCK_WRAPPER_ID);
    }

    static clockSize(): { width: number; height: number }
    {
        const rect = document.querySelector(CLOCK_SELECTOR)?.getBoundingClientRect();
        return { width: rect?.width ?? 0, height: rect?.height ?? 0 };
    }

    // Turns a point of the page (event.clientX/Y) into output-local coordinates.
    static toMonitor(pageX: number, pageY: number): { x: number; y: number }
    {
        return { x: pageX + ClockWindow.surfaceOrigin.x, y: pageY + ClockWindow.surfaceOrigin.y };
    }

    static holdSurface(): void
    {
        ClockWindow.surfaceHeld = true;
    }

    static async releaseSurface(): Promise<void>
    {
        ClockWindow.surfaceHeld = false;
        await ClockWindow.fitSurface();
    }

    // Shows or hides everything in the window, without losing a captured pointer.
    static setVisible(visible: boolean): void
    {
        const root = document.getElementById(SURFACE_ROOT_ID);
        if (root)
        {
            root.style.opacity = visible ? "" : "0";
        }
    }

    // A window that moves under a resting pointer gets no new pointer position: the next click
    // would land where the pointer was in the old window, on a wrong menu entry for example.
    // So nothing takes the pointer until it reports another position than the last one.
    private static ignorePointerUntilMoved(root: HTMLElement): void
    {
        if (ClockWindow.lastPointer)
        {
            root.style.pointerEvents = "none";
        }
    }

    private static trackPointer(event: PointerEvent): void
    {
        const last = ClockWindow.lastPointer;
        if (last?.x === event.screenX && last.y === event.screenY)
        {
            return;
        }
        ClockWindow.lastPointer = { x: event.screenX, y: event.screenY };
        const root = document.getElementById(SURFACE_ROOT_ID);
        if (root)
        {
            root.style.pointerEvents = "";
        }
    }

    static
    {
        window.addEventListener("pointermove", ClockWindow.trackPointer, { capture: true });
        window.addEventListener("pointerdown", ClockWindow.trackPointer, { capture: true });
    }

    // Clock and open menu together, in page coordinates.
    private static contentBounds(): { left: number; top: number; right: number; bottom: number } | null
    {
        const rect = document.querySelector(CLOCK_SELECTOR)?.getBoundingClientRect();
        if (!rect)
        {
            return null;
        }
        const menu = document.querySelector(CLOCK_MENU_SELECTOR)?.getBoundingClientRect();
        return {
            left: Math.min(rect.left, menu?.left ?? rect.left),
            top: Math.min(rect.top, menu?.top ?? rect.top),
            right: Math.max(rect.right, menu?.right ?? rect.right),
            bottom: Math.max(rect.bottom, menu?.bottom ?? rect.bottom),
        };
    }

    // Layer-shell path: moves and sizes the window to the clock and the open menu. Then the click
    // area, on every path.
    static async fitSurface(): Promise<void>
    {
        if (await ClockWindow.isLayerShell())
        {
            const bounds = ClockWindow.contentBounds();
            const root = document.getElementById(SURFACE_ROOT_ID);
            if (!bounds || !root || ClockWindow.surfaceHeld)
            {
                return;
            }
            const from = ClockWindow.toMonitor(bounds.left, bounds.top);
            const to = ClockWindow.toMonitor(bounds.right, bounds.bottom);
            const x = Math.floor(from.x) - SURFACE_MARGIN;
            const y = Math.floor(from.y) - SURFACE_MARGIN;
            if (x !== ClockWindow.surfaceOrigin.x || y !== ClockWindow.surfaceOrigin.y)
            {
                ClockWindow.ignorePointerUntilMoved(root);
            }
            ClockWindow.surfaceOrigin = { x, y };
            root.style.transform = `translate(${-x}px, ${-y}px)`;
            await invoke("set_overlay_surface", {
                x,
                y,
                w: Math.ceil(to.x) + SURFACE_MARGIN - x,
                h: Math.ceil(to.y) + SURFACE_MARGIN - y,
            });
        }
        ClockWindow.updateInputRegion();
    }

    // Only the clock takes clicks; the transparent rest of the window lets them through: the
    // margin on the layer-shell path, and elsewhere what GTK's minimum size adds.
    // While the right-click menu is open, the region spans clock and menu together.
    private static updateInputRegion(): void
    {
        const bounds = ClockWindow.contentBounds();
        if (!bounds)
        {
            return;
        }
        // ponytail: one bounding box (the command takes one rect), so the gap between clock and
        // menu also blocks clicks while the menu is open. Send a list of rects if that bothers.
        const { left, top, right, bottom } = bounds;
        invoke("set_input_region", {
            x: Math.floor(left),
            y: Math.floor(top),
            w: Math.ceil(right - Math.floor(left)),
            h: Math.ceil(bottom - Math.floor(top)),
        }).catch(() =>
        {
            // The command only exists on Linux; elsewhere the window has no such problem.
        });
    }

    // Output-local position of the clock; the window follows (layer-shell path only).
    static async placeClock(x: number, y: number): Promise<void>
    {
        const wrapper = ClockWindow.wrapper();
        if (wrapper)
        {
            wrapper.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        }
        await ClockWindow.fitSurface();
    }

    // Outside layer-shell the window is exactly as large as the clock.
    static async fitWindowToClock(): Promise<void>
    {
        if (await ClockWindow.isLayerShell())
        {
            return;
        }
        const { width, height } = ClockWindow.clockSize();
        if (width > 0 && height > 0)
        {
            await getCurrentWindow().setSize(new LogicalSize(width + 2, height + 2));
        }
    }

    static async fetchMonitors(): Promise<Monitor[]>
    {
        try
        {
            return await invoke<Monitor[]>("get_monitors");
        }
        catch (error)
        {
            console.error("get_monitors failed:", error);
            return [];
        }
    }
}

// Keeps a failed request from showing up as an unhandled rejection; every reader handles it.
ClockWindow.overlayState.catch(() => undefined);
