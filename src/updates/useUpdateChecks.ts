import { useEffect } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { ATOMS } from "../settings/atoms";
import { AppUpdates } from "./AppUpdates";

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
// After a failed try, e.g. started with the computer before the network was up.
const RETRY_MS = 10 * 60 * 1000;

// Looks for a new version at start, once a day and after a change of the channel. Only reports
// it (ATOMS.AVAILABLE_UPDATE), never installs. Runs in the clock window only.
export function useUpdateChecks(): void
{
    const beta = useAtomValue(ATOMS.BETA_UPDATES);
    const setAvailable = useSetAtom(ATOMS.AVAILABLE_UPDATE);

    useEffect(() =>
    {
        let cancelled = false;
        let timer: number | undefined;

        async function check()
        {
            let nextTry = CHECK_INTERVAL_MS;
            try
            {
                const available = await AppUpdates.check(beta);
                if (!cancelled)
                {
                    setAvailable(available);
                }
            }
            catch (error)
            {
                nextTry = AppUpdates.errorOf(error) === "offline" ? RETRY_MS : CHECK_INTERVAL_MS;
            }
            if (!cancelled)
            {
                timer = window.setTimeout(check, nextTry);
            }
        }

        void check();
        return () =>
        {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [beta, setAvailable]);
}
