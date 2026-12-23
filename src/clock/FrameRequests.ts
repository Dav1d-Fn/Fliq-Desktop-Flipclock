type FrameSource = Pick<Window, "requestAnimationFrame">;

// Runs `action` and swallows the last animation frame it requests; earlier ones are passed on.
export function withoutLastFrameRequest(source: FrameSource, action: () => void): void
{
    const original = source.requestAnimationFrame;
    const requested: FrameRequestCallback[] = [];
    source.requestAnimationFrame = (callback) => requested.push(callback);
    try
    {
        action();
    }
    finally
    {
        source.requestAnimationFrame = original;
    }
    requested.slice(0, -1).forEach((callback) => source.requestAnimationFrame(callback));
}
