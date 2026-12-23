/** Up to two decimals, without trailing zeros: 1.5%, 0.85%, 12%. */
export function formatPercent(value: number): string {
    return `${Number(value.toFixed(2)).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
}
