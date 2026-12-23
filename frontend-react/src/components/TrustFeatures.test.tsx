import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { DrawdownRequest, RateChangeRequest, SecondOpinionPublicView, TrustPerformance as Perf } from '../lib/api';

import { MyRateChange, RateChangeQueue } from './RateChanges';
import { SecondOpinions } from './SecondOpinions';
import { TrustPerformance } from './TrustPerformance';
import SecondOpinionPage from '../pages/SecondOpinionPage';

const mocks = vi.hoisted(() => ({
    api: {
        createRateChangeRequest: vi.fn(),
        cancelRateChangeRequest: vi.fn(),
        reviewRateChangeRequest: vi.fn(),
        inviteSecondOpinion: vi.fn(),
        revokeSecondOpinion: vi.fn(),
        getSecondOpinionByToken: vi.fn(),
        submitSecondOpinion: vi.fn(),
    },
}));

vi.mock('../lib/api', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/api')>()),
    api: mocks.api,
}));

const rates = { monthly_cents: 260000, monthly: 2600, weekly: 600, daily: 120, expected_weekly_hours: 20 };

const pendingRate: RateChangeRequest = {
    id: 'r1', user_id: 'u1', user_email: 'holder@example.org', user_name: 'Holder',
    current: rates,
    requested: { monthly_cents: 312000, monthly: 3120, weekly: 720, daily: 144, expected_weekly_hours: 20 },
    requested_monthly_rate_cents: 312000, reason: 'More hours on outreach', status: 'pending',
    requested_at: '2026-12-01T10:00:00',
};

const drawdown: DrawdownRequest = {
    id: 'd1', user_id: 'u1', user_email: 'holder@example.org', user_name: 'Holder',
    spiritual_alignment: 'Prayed on it', funding_category: 'purchase', purchase_amount: 500,
    purchase_details: 'Laptop', routing_number_last4: '1234', account_number_last4: '5678',
    status: 'pending', requested_at: '2026-12-01T10:00:00', second_opinions: [],
} as unknown as DrawdownRequest;

beforeEach(() => {
    Object.values(mocks.api).forEach((fn) => fn.mockReset());
});

describe('MyRateChange', () => {
    it('previews weekly and daily figures and sends only what changed', async () => {
        const onChanged = vi.fn();
        mocks.api.createRateChangeRequest.mockResolvedValue(pendingRate);
        render(<MyRateChange rates={rates} requests={[]} onChanged={onChanged} />);

        await userEvent.click(screen.getByRole('button', { name: 'Ask for a change' }));
        await userEvent.type(screen.getByLabelText('New monthly rate (USD)'), '3120');
        expect(screen.getByText(/Works out to \$720\.00 a week and \$144\.00 a day/)).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
        expect(screen.getByText('Say briefly why the change is needed.')).toBeInTheDocument();
        expect(mocks.api.createRateChangeRequest).not.toHaveBeenCalled();

        await userEvent.type(screen.getByLabelText('Why is the change needed?'), 'More hours');
        await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
        await waitFor(() => expect(mocks.api.createRateChangeRequest).toHaveBeenCalledWith({
            requested_monthly_rate: 3120, requested_weekly_hours: undefined, reason: 'More hours',
        }));
        expect(onChanged).toHaveBeenCalled();
    });

    it('shows a pending request with a cancel action instead of the form', async () => {
        mocks.api.cancelRateChangeRequest.mockResolvedValue({ ...pendingRate, status: 'cancelled' });
        render(<MyRateChange rates={rates} requests={[pendingRate]} onChanged={vi.fn()} />);
        expect(screen.queryByRole('button', { name: 'Ask for a change' })).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Cancel this request' }));
        expect(mocks.api.cancelRateChangeRequest).toHaveBeenCalledWith('r1');
    });
});

describe('RateChangeQueue', () => {
    it('approves with a note', async () => {
        mocks.api.reviewRateChangeRequest.mockResolvedValue({ ...pendingRate, status: 'approved' });
        render(<RateChangeQueue requests={[pendingRate]} currentUserId="admin" isAdmin onChanged={vi.fn()} />);
        await userEvent.type(screen.getByLabelText('Note to the requester (optional)'), 'Agreed');
        await userEvent.click(screen.getByRole('button', { name: 'Approve and update the trust' }));
        expect(mocks.api.reviewRateChangeRequest).toHaveBeenCalledWith('r1', 'approved', 'Agreed');
    });

    it('does not let a non-admin decide their own request', () => {
        render(<RateChangeQueue requests={[pendingRate]} currentUserId="u1" isAdmin={false} onChanged={vi.fn()} />);
        expect(screen.queryByRole('button', { name: 'Approve and update the trust' })).not.toBeInTheDocument();
        expect(screen.getByText(/This is your own request/)).toBeInTheDocument();
    });
});

describe('SecondOpinions', () => {
    it('shows the review link to copy when email is not configured', async () => {
        mocks.api.inviteSecondOpinion.mockResolvedValue({
            opinion: { id: 'o1', reviewer_name: 'Pastor Ann', reviewer_email: 'ann@church.example', invited_at: '2026-12-01T10:00:00', expires_at: '2026-12-15T10:00:00', state: 'awaiting' },
            email_sent: false,
            review_url: 'http://localhost:5173/second-opinion/abc',
        });
        render(<SecondOpinions request={drawdown} canInvite onChanged={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: 'Ask for a second opinion' }));
        await userEvent.type(screen.getByLabelText('Their name'), 'Pastor Ann');
        await userEvent.type(screen.getByLabelText('Their email'), 'ann@church.example');
        await userEvent.click(screen.getByRole('button', { name: 'Send invitation' }));

        await waitFor(() => expect(screen.getByLabelText('Review link')).toHaveValue('http://localhost:5173/second-opinion/abc'));
        expect(mocks.api.inviteSecondOpinion).toHaveBeenCalledWith('d1', {
            reviewer_name: 'Pastor Ann', reviewer_email: 'ann@church.example', message: undefined,
        });
    });

    it('renders nothing on a decided request with no opinions', () => {
        const { container } = render(<SecondOpinions request={{ ...drawdown, status: 'approved' }} canInvite={false} onChanged={vi.fn()} />);
        expect(container).toBeEmptyDOMElement();
    });
});

describe('SecondOpinionPage', () => {
    const view: SecondOpinionPublicView = {
        reviewer_name: 'Pastor Ann', invited_by_name: 'Holder', requester_name: 'Holder',
        funding_category: 'purchase', amount_cents: 50000, purchase_details: 'Laptop',
        spiritual_alignment: 'Prayed on it', requested_at: '2026-12-01T10:00:00',
        request_status: 'pending', expires_at: '2026-12-15T10:00:00', state: 'awaiting',
    };

    const renderPage = () => render(
        <MemoryRouter initialEntries={['/second-opinion/tok123']}>
            <Routes><Route path="/second-opinion/:token" element={<SecondOpinionPage />} /></Routes>
        </MemoryRouter>
    );

    it('requires a comment for concerns, then records the reply', async () => {
        mocks.api.getSecondOpinionByToken.mockResolvedValue(view);
        mocks.api.submitSecondOpinion.mockResolvedValue({ ...view, state: 'responded', verdict: 'concerns', comment: 'Too much' });
        renderPage();

        expect(await screen.findByRole('heading', { name: 'Holder asked for $500.00' })).toBeInTheDocument();
        expect(screen.queryByText(/1234|5678/)).not.toBeInTheDocument();

        await userEvent.click(screen.getByLabelText(/I have concerns/));
        await userEvent.click(screen.getByRole('button', { name: 'Send my opinion' }));
        expect(screen.getByText(/Say briefly what concerns you/)).toBeInTheDocument();

        await userEvent.type(screen.getByLabelText('What concerns you?'), 'Too much');
        await userEvent.click(screen.getByRole('button', { name: 'Send my opinion' }));
        expect(await screen.findByText('Thank you, your reply was recorded')).toBeInTheDocument();
        expect(mocks.api.submitSecondOpinion).toHaveBeenCalledWith('tok123', { verdict: 'concerns', comment: 'Too much' });
    });

    it('explains an unusable link', async () => {
        mocks.api.getSecondOpinionByToken.mockRejectedValue(new Error('This link has expired.'));
        renderPage();
        expect(await screen.findByText('This link cannot be used')).toBeInTheDocument();
        expect(screen.getByText('This link has expired.')).toBeInTheDocument();
    });
});

describe('TrustPerformance', () => {
    it('shows an em dash before any return is recorded', () => {
        const perf: Perf = {
            inception: '2026-01-01T00:00:00', total_returns_cents: 0, total_returns: 0, months_with_returns: 0,
            return_since_inception_percent: null, average_monthly_return_percent: null, annualised_return_percent: null,
            history: [],
        };
        render(<TrustPerformance performance={perf} />);
        expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    });
});
