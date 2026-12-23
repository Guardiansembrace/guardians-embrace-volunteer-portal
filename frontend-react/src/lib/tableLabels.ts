/**
 * Mobile labels for every `.table`.
 *
 * Below 768px the global `.table` style stacks each row into a card and shows
 * each cell's `data-label` beside its value. Tables that never set the
 * attribute rendered bare values ("2026-W42 / DRAFT / 9.0h") with no idea which
 * column was which. This copies each column's header text onto its cells, so
 * every table — current and future — gets labels without touching its markup.
 *
 * Cells that already carry a `data-label` keep it, and cells spanning several
 * columns (empty-state rows) are skipped rather than mislabelled.
 */
export function labelTableCells(root: ParentNode = document): void {
    root.querySelectorAll<HTMLTableElement>('table.table').forEach((table) => {
        const headers = Array.from(table.querySelectorAll<HTMLTableCellElement>('thead tr:last-child th'))
            .flatMap((th) => Array<string>(th.colSpan || 1).fill(th.textContent?.trim() ?? ''));
        if (headers.length === 0) return;

        table.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach((row) => {
            let column = 0;
            Array.from(row.cells).forEach((cell) => {
                const span = cell.colSpan || 1;
                if (span === 1 && !cell.hasAttribute('data-label') && headers[column]) {
                    cell.setAttribute('data-label', headers[column]);
                }
                column += span;
            });
        });
    });
}

/** Keep labels in step as React renders and re-renders tables. */
export function installTableLabels(): () => void {
    let scheduled = false;
    const run = () => {
        scheduled = false;
        labelTableCells();
    };
    const observer = new MutationObserver(() => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(run);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    labelTableCells();
    return () => observer.disconnect();
}
