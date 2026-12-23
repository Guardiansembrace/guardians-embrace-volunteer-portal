import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2 } from 'lucide-react';

export interface ActionItem {
    key: string;
    count: number;
    label: string;
    href: string;
    icon: ReactNode;
}

/**
 * The decisions waiting on this admin, ahead of every stat and workspace card.
 *
 * Only items the admin can act on are passed in, and only non-zero ones are
 * shown, so an empty list genuinely means nothing is waiting.
 */
export function NeedsActionPanel({ items, isLoading }: { items: ActionItem[]; isLoading: boolean }) {
    const waiting = items.filter((item) => item.count > 0);

    return (
        <section className="needs-action" aria-labelledby="needs-action-heading">
            <h2 id="needs-action-heading" className="needs-action-title">Needs your action</h2>
            {isLoading ? (
                <p className="needs-action-empty">Checking for anything waiting on you…</p>
            ) : waiting.length === 0 ? (
                <p className="needs-action-empty">
                    <CheckCircle2 size={18} style={{ color: 'var(--color-success, #16a34a)' }} />
                    You are all caught up. Nothing is waiting on a decision.
                </p>
            ) : (
                <ul className="needs-action-list">
                    {waiting.map((item) => (
                        <li key={item.key}>
                            <Link to={item.href} className="needs-action-item">
                                <span className="needs-action-icon" aria-hidden="true">{item.icon}</span>
                                <span className="needs-action-count">{item.count}</span>
                                <span className="needs-action-label">{item.label}</span>
                                <span className="needs-action-cta">
                                    Review <ArrowRight size={14} aria-hidden="true" />
                                </span>
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
