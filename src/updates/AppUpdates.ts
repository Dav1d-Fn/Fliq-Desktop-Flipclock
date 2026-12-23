import { invoke } from "@tauri-apps/api/core";

export interface AvailableUpdate
{
    version: string;
    // An older, finished release, offered to leave an installed beta.
    goesBack: boolean;
}

// Reasons src-tauri/src/updates.rs gives; the texts are strings.updates.errors.
export type UpdateError = "unsupported" | "no-package" | "offline" | "cancelled" | "failed";

const UPDATE_ERRORS: UpdateError[] = ["unsupported", "no-package", "offline", "cancelled", "failed"];

// Looking for a new version and installing it. The work happens in Rust.
export class AppUpdates
{
    static check(beta: boolean): Promise<AvailableUpdate | null>
    {
        return invoke<AvailableUpdate | null>("check_for_update", { beta });
    }

    // Restarts Fliq when done, so it only ever returns by failing.
    static install(beta: boolean): Promise<void>
    {
        return invoke("install_update", { beta });
    }

    static errorOf(error: unknown): UpdateError
    {
        return UPDATE_ERRORS.find((known) => known === error) ?? "failed";
    }
}
