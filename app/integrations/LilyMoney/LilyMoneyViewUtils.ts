/**
 *
 */
export interface BalancePoint {
    recordId: number;
    timestamp: number;
    balanceCents: number;
}

/**
 *
 */
export interface JobActivityRow {
    key: string;
    recordId: number | null;
    timestamp: number;
    identityId: string;
    playerName: string;
    jobId: string;
    action: string;
    sourceId: string;
    quantity: number;
    amountCents: number;
    current: boolean;
}

/**
 *
 */
export interface CompressedJobActivityRow {
    key: string;
    identityId: string;
    playerName: string;
    jobId: string;
    action: string;
    sourceId: string;
    quantity: number;
    amountCents: number;
    currentGroups: number;
    historyGroups: number;
}

/**
 * Build a right-continuous step chart: keep the previous value until the
 * next observation, then change vertically at that observation's position.
 * Every segment starts independently; never draw across a logging gap.
 * Three paths are cheaper to render than thousands of individual SVG lines.
 */
export function buildBalanceStepPaths(
    segments: readonly (readonly BalancePoint[])[],
    pointX: (point: BalancePoint) => number,
    pointY: (point: BalancePoint) => number
): { flat: string; gain: string; loss: string; singletons: BalancePoint[] } {
    const flat: string[] = [];
    const gain: string[] = [];
    const loss: string[] = [];
    const singletons: BalancePoint[] = [];
    const coordinate = (value: number): number => Math.round(value * 100) / 100;

    for (const segment of segments) {
        const first = segment[0];
        if (!first) continue;
        if (segment.length === 1) {
            singletons.push(first);
            continue;
        }

        let drawn = false;
        let x = coordinate(pointX(first));
        let y = coordinate(pointY(first));
        for (let index = 1; index < segment.length; index++) {
            const previous = segment[index - 1]!;
            const next = segment[index]!;
            const nextX = coordinate(pointX(next));
            const nextY = coordinate(pointY(next));

            if (nextX !== x) {
                flat.push(`M${x} ${y}H${nextX}`);
                drawn = true;
            }
            if (nextY !== y) {
                const changes = next.balanceCents > previous.balanceCents ? gain : loss;
                changes.push(`M${nextX} ${y}V${nextY}`);
                drawn = true;
            }

            x = nextX;
            y = nextY;
        }
        // Identical coordinates can occur for multiple events in one tick.
        if (!drawn) singletons.push(first);
    }

    return { flat: flat.join(" "), gain: gain.join(" "), loss: loss.join(" "), singletons };
}

/** Aggregate filtered activity without merging different jobs, actions, items or player identities. */
export function compressJobActivity(rows: readonly JobActivityRow[]): CompressedJobActivityRow[] {
    const groups = new Map<string, CompressedJobActivityRow>();

    // The activity rows are newest first, so keep the most recent display name
    // for a player who has used multiple names.
    for (const row of rows) {
        const identity = row.identityId ? ["id", row.identityId] : ["name", row.playerName];
        const key = JSON.stringify([identity, row.jobId, row.action, row.sourceId]);
        let group = groups.get(key);
        if (!group) {
            group = {
                key,
                identityId: row.identityId,
                playerName: row.playerName,
                jobId: row.jobId,
                action: row.action,
                sourceId: row.sourceId,
                quantity: 0,
                amountCents: 0,
                currentGroups: 0,
                historyGroups: 0,
            };
            groups.set(key, group);
        }

        group.quantity += row.quantity;
        group.amountCents += row.amountCents;
        if (row.current) group.currentGroups++;
        else group.historyGroups++;
    }

    return [...groups.values()].sort(
        (a, b): number =>
            b.quantity - a.quantity ||
            b.amountCents - a.amountCents ||
            a.playerName.localeCompare(b.playerName) ||
            a.jobId.localeCompare(b.jobId) ||
            a.action.localeCompare(b.action) ||
            a.sourceId.localeCompare(b.sourceId) ||
            a.key.localeCompare(b.key)
    );
}
