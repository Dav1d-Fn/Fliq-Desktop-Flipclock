import { useState } from "react";
import { Button, SegmentedControl } from "@mantine/core";
import { useAtom, useSetAtom } from "jotai";
import { useStrings } from "../../../i18n/useStrings";
import { ATOMS } from "../../../settings/atoms";
import { AppUpdates, type UpdateError } from "../../../updates/AppUpdates";
import { useAvailableUpdate } from "../../../updates/useAvailableUpdate";
import { SettingRow } from "../controls/SettingRow";
import { SettingsCard } from "../controls/SettingsCard";
import { useAppVersion } from "../useAppVersion";

type Progress = "idle" | "checking" | "upToDate" | "installing";

// Release or beta versions, looking for a new one and installing it.
export function UpdatesCard()
{
    const strings = useStrings().updates;
    const version = useAppVersion();
    const [beta, setBeta] = useAtom(ATOMS.BETA_UPDATES);
    const setAvailable = useSetAtom(ATOMS.AVAILABLE_UPDATE);
    const available = useAvailableUpdate();
    const [progress, setProgress] = useState<Progress>("idle");
    const [error, setError] = useState<UpdateError | null>(null);
    const busy = progress === "checking" || progress === "installing";

    async function check(channelIsBeta: boolean)
    {
        setError(null);
        setProgress("checking");
        try
        {
            const found = await AppUpdates.check(channelIsBeta);
            setAvailable(found);
            setProgress(found ? "idle" : "upToDate");
        }
        catch (reason)
        {
            setError(AppUpdates.errorOf(reason));
            setProgress("idle");
        }
    }

    function changeChannel(value: string)
    {
        const channelIsBeta = value === "beta";
        setBeta(channelIsBeta);
        // What the other channel offered does not count any more.
        setAvailable(null);
        void check(channelIsBeta);
    }

    async function install()
    {
        setError(null);
        setProgress("installing");
        try
        {
            await AppUpdates.install(beta);
        }
        catch (reason)
        {
            setError(AppUpdates.errorOf(reason));
            setProgress("idle");
        }
    }

    function status(): string
    {
        if (error)
        {
            return strings.errors[error];
        }
        if (progress === "checking")
        {
            return strings.checking;
        }
        if (progress === "installing")
        {
            return strings.installing;
        }
        if (available)
        {
            return available.goesBack ? strings.goesBack(available.version) : strings.available(available.version);
        }
        return progress === "upToDate" ? strings.upToDate : strings.idle;
    }

    return (
        <SettingsCard title={strings.card}>
            <SettingRow label={strings.channelLabel} description={strings.channelDescription}>
                <SegmentedControl
                    aria-label={strings.channelLabel}
                    value={beta ? "beta" : "release"}
                    onChange={changeChannel}
                    disabled={busy}
                    data={[
                        { value: "release", label: strings.release },
                        { value: "beta", label: strings.beta },
                    ]}
                />
            </SettingRow>
            <SettingRow
                label={version ? strings.installed(version) : strings.card}
                description={<span role="status">{status()}</span>}
            >
                {available
                    ? (
                        <Button loading={busy} onClick={() => void install()}>
                            {available.goesBack ? strings.switchButton : strings.installButton}
                        </Button>
                    )
                    : (
                        <Button variant="default" loading={busy} onClick={() => void check(beta)}>
                            {strings.checkButton}
                        </Button>
                    )}
            </SettingRow>
        </SettingsCard>
    );
}
