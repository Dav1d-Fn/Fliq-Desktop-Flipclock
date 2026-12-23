import Tick from "@pqina/flip";
import { withoutLastFrameRequest } from "./FrameRequests";

// One Tick.js instance on a block's content element.
//
// On its first value Tick.js starts a requestAnimationFrame loop that redraws forever, on every
// frame, and even goes on after destroy: a busy clock while nothing changes, and one more loop
// for every remounted block. That loop is dropped here; the views are drawn when a value comes
// in instead. A flipping card animates with frame requests of its own.
export class TickRoot
{
    private readonly root: HTMLElement;
    private readonly tick: ReturnType<typeof Tick.DOM.create>;
    private started = false;

    constructor(root: HTMLElement)
    {
        this.root = root;
        this.tick = Tick.DOM.create(root);
    }

    // New values by data-key; unchanged ones draw nothing.
    show(values: Record<string, string>): void
    {
        if (this.started)
        {
            this.tick.value = values;
        }
        else
        {
            this.started = true;
            // The first value starts the loop, its request is the last thing that happens.
            withoutLastFrameRequest(window, () =>
            {
                this.tick.value = values;
            });
        }
        this.tick.baseDefinition.presenter.draw();
    }

    destroy(): void
    {
        Tick.DOM.destroy(this.root);
    }
}
