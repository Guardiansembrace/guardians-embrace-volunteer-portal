import { describe, expect, it } from 'vitest';
import { labelTableCells } from './tableLabels';

function render(html: string): HTMLElement {
    const root = document.createElement('div');
    root.innerHTML = html;
    return root;
}

const labels = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('tbody td')).map((td) => td.getAttribute('data-label'));

describe('labelTableCells', () => {
    it('copies each column header onto its cells', () => {
        const root = render(`
            <table class="table">
                <thead><tr><th>Week</th><th>Status</th><th>Hours</th></tr></thead>
                <tbody><tr><td>2026-W42</td><td>Draft</td><td>9.0h</td></tr></tbody>
            </table>`);

        labelTableCells(root);

        expect(labels(root)).toEqual(['Week', 'Status', 'Hours']);
    });

    it('keeps labels a cell already sets', () => {
        const root = render(`
            <table class="table">
                <thead><tr><th>Week</th><th>Status</th></tr></thead>
                <tbody><tr><td data-label="Custom">x</td><td>y</td></tr></tbody>
            </table>`);

        labelTableCells(root);

        expect(labels(root)).toEqual(['Custom', 'Status']);
    });

    it('skips spanning cells and keeps later columns aligned', () => {
        const root = render(`
            <table class="table">
                <thead><tr><th>A</th><th>B</th><th>C</th></tr></thead>
                <tbody>
                    <tr><td colspan="3">No results</td></tr>
                    <tr><td colspan="2">wide</td><td>c</td></tr>
                </tbody>
            </table>`);

        labelTableCells(root);

        expect(labels(root)).toEqual([null, null, 'C']);
    });

    it('leaves tables without the shared class alone', () => {
        const root = render(`
            <table><thead><tr><th>A</th></tr></thead><tbody><tr><td>a</td></tr></tbody></table>`);

        labelTableCells(root);

        expect(labels(root)).toEqual([null]);
    });
});
