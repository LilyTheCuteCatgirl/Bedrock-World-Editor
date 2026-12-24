import type { JSX } from "preact";
import _React, { useEffect, useRef, useState } from "preact/compat";

import type { Integration, IntegrationMenuProps } from ".";
import { detectLilyMoneyData, scanLilyMoneyData, type LilyMoneyDiscoveryResult } from "./LilyMoney/LilyMoneyData";
import LilyMoneyWorkspace from "./LilyMoney/LilyMoneyWorkspace";
import { applyLilyMoneyEdit, editModeAllowed, LilyMoneyRescanRequired } from "./LilyMoney/LilyMoneyEdits";
import type { AdminEdit } from "./LilyMoney/LilyMoneyEditTypes";

const LilyMoney = {
    id: "LilyMoney",
    name: "LilyMoney",
    author: "LilyTheCuteCatgirl",
    description: "LilyMoney economy database integration.",

    async checkIfDetected(tab: TabManagerTab): Promise<boolean> {
        return await detectLilyMoneyData(tab);
    },

    integrationMenu(props: IntegrationMenuProps): JSX.Element {
        const [result, setResult] = useState<LilyMoneyDiscoveryResult | null>(null);
        const [progress, setProgress] = useState<string>("Waiting to scan...");
        const [fatalError, setFatalError] = useState<string | null>(null);
        const [scanNumber, setScanNumber] = useState<number>(0);
        const [scanning, setScanning] = useState<boolean>(true);

        const [editing, setEditing] = useState(false);
        const editLock = useRef(false);

        const applyEdit = async (edit: AdminEdit): Promise<void> => {
            if (!result || scanning || fatalError || editLock.current) throw new Error("Wait for a complete scan before editing.");
            editLock.current = true;
            setEditing(true);
            try {
                await applyLilyMoneyEdit(props.tab, result, edit);
                setScanning(true);
                setScanNumber(current => current + 1);
            } catch (error) {
                // Invalid input may be corrected immediately; stale or uncertain
                // writes require a fresh scan before another edit.
                if (error instanceof LilyMoneyRescanRequired) setFatalError(error.message);
                throw error;
            } finally {
                editLock.current = false;
                setEditing(false);
            }
        };

        const requestRescan = (): void => {
            if (scanning || editLock.current) return;
            setScanning(true);
            setFatalError(null);
            setScanNumber((current: number): number => current + 1);
        };

        useEffect((): (() => void) => {
            let cancelled: boolean = false;

            setScanning(true);
            setFatalError(null);
            setProgress("Starting LilyMoney scan...");

            scanLilyMoneyData(
                props.tab,
                (message: string): void => {
                    if (!cancelled) setProgress(message);
                },
                scanNumber > 0
            ).then(
                (scanResult: LilyMoneyDiscoveryResult): void => {
                    if (cancelled) return;

                    setResult(scanResult);
                    setProgress("Scan complete");
                },
                (error: unknown): void => {
                    if (cancelled) return;

                    const message: string = error instanceof Error ? (error.stack ?? error.message) : String(error);

                    setFatalError(message);
                    setProgress("Scan failed");

                    console.error("[integration::LilyMoney] Data scan failed:", error);
                }
            ).finally((): void => {
                if (!cancelled) setScanning(false);
            });

            return (): void => {
                cancelled = true;
            };
        }, [props.tab, scanNumber]);

        if (fatalError !== null && result === null) {
            return (
                <div
                    style={{
                        height: "100%",
                        boxSizing: "border-box",
                        overflow: "auto",
                        padding: "20px",
                    }}
                >
                    <button type="button" class="genericRoundButton" onClick={(): void => void props.closeIntegrationMenu()}>
                        ← Back
                    </button>

                    <h2>LilyMoney</h2>
                    <h3>Database scan failed</h3>
                    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{fatalError}</pre>

                    <button type="button" class="genericRoundButton" disabled={scanning} onClick={requestRescan}>
                        Try Again
                    </button>
                </div>
            );
        }

        if (result === null) {
            return (
                <div
                    style={{
                        height: "100%",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        boxSizing: "border-box",
                        padding: "24px",
                    }}
                >
                    <div style={{ textAlign: "center", maxWidth: "520px" }}>
                        <div style={{ fontSize: "28px", fontWeight: 760 }}>LilyMoney</div>
                        <div style={{ opacity: 0.7, marginTop: "7px" }}>{progress}</div>
                    </div>
                </div>
            );
        }

        return (
            <LilyMoneyWorkspace
                result={result}
                progress={progress}
                scanning={scanning}
                scanError={fatalError}
                onBack={(): void => void props.closeIntegrationMenu()}
                onRescan={requestRescan}
                onEdit={editModeAllowed(props.tab) && !!result.editSnapshot?.world ? applyEdit : undefined}
                editDisabled={scanning || editing || fatalError !== null}
                editing={editing}
            />
        );
    },
} satisfies Integration;

export default LilyMoney;
