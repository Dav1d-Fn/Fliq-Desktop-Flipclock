// Runs with `npm test` (node --test, no extra dependency).
// The clock must not repaint on every frame while nothing visible changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withoutLastFrameRequest } from "../src/clock/FrameRequests.ts";
import { progressSteps } from "../src/clock/ProgressShare.ts";

test("a smooth bar repaints once per pixel, never on every frame", () =>
{
    assert.equal(progressSteps(3.3), 3);
    // Hour and day bars move less than a pixel per second; the first draw has no travel yet.
    assert.equal(progressSteps(0.05), 1);
    assert.equal(progressSteps(-Infinity), 1);
    assert.equal(progressSteps(500), 20);
});

test("only the last frame request is swallowed, and the original is put back", () =>
{
    const passedOn: string[] = [];
    const requestAnimationFrame = (callback: FrameRequestCallback) =>
    {
        passedOn.push(callback.name);
        return 0;
    };
    const source = { requestAnimationFrame };
    const cleanup = () => undefined;
    const endlessLoop = () => undefined;
    withoutLastFrameRequest(source, () =>
    {
        source.requestAnimationFrame(cleanup);
        source.requestAnimationFrame(endlessLoop);
    });
    assert.deepEqual(passedOn, ["cleanup"]);
    assert.equal(source.requestAnimationFrame, requestAnimationFrame);

    assert.throws(() => withoutLastFrameRequest(source, () =>
    {
        throw new Error("broken");
    }));
    assert.equal(source.requestAnimationFrame, requestAnimationFrame);
});
