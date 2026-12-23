import { useAtomValue } from "jotai";
import { ATOMS } from "../settings/atoms";
import { useAppVersion } from "../windows/styling/useAppVersion";
import type { AvailableUpdate } from "./AppUpdates";

// The version found last. It stays stored until the next check, so right after installing it
// (or offline) it can be the running one: then there is nothing to offer.
export function useAvailableUpdate(): AvailableUpdate | null
{
    const available = useAtomValue(ATOMS.AVAILABLE_UPDATE);
    const running = useAppVersion();
    return available && running && available.version !== running ? available : null;
}
