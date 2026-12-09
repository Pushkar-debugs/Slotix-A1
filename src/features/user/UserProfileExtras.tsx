import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  CheckCircle2,
  LifeBuoy,
  MessageSquare,
  Phone,
  ShieldAlert,
  Star,
  Timer,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useToast } from '../../components/Toast';
import { ActionButton, SectionHeader, SurfaceCard } from '../../components/ui/SlotixUI';
import { BookingRecord } from '../../types/slotix';
import { formatDateTime } from '../../utils/format';

interface EmergencyContact {
  id: number;
  contactName: string;
  relationship: string;
  phone: string;
  alternatePhone: string | null;
  notes: string | null;
  updatedAt: string;
}

interface FeedbackRow {
  id: number;
  rating: number;
  comment: string | null;
  adminNotes: string | null;
  createdAt: string;
  locationName: string;
  bookingRef: string;
}

interface EligibleBooking {
  bookingId: number;
  bookingRef: string;
  locationName: string;
  slotCode: string;
  plateNumber: string;
  endTime: string;
}

interface SupportReportRow {
  id: number;
  reportRef: string;
  category: string;
  priority: string;
  subject: string;
  description: string;
  status: string;
  resolutionNotes: string | null;
  createdAt: string;
}

interface SupportMessageRow {
  id: number;
  body: string;
  authorRole: string;
  authorName?: string;
  createdAt: string;
}

interface DisputeRow {
  id: number;
  disputeRef: string;
  category: string;
  description: string;
  status: string;
  resolutionNotes: string | null;
  createdAt: string;
  bookingRef: string;
  locationName: string;
}

interface ModificationRow {
  id: number;
  bookingRef: string;
  locationName: string;
  requestedStartTime: string;
  requestedEndTime: string;
  reason: string | null;
  status: string;
  reviewNotes: string | null;
  createdAt: string;
}

interface NotificationRow {
  id: number;
  title: string;
  body: string;
  category: string;
  isRead: boolean;
  createdAt: string;
}

const STATUS_STYLES: Record<string, string> = {
  open: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  in_review: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  investigating: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  resolved: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  approved: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  closed: 'bg-[#162228] text-[#8B9BA3] border-[#32383B]',
  rejected: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
};

function StatusChip({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold capitalize ${
        STATUS_STYLES[status] || STATUS_STYLES.closed
      }`}
    >
      {status.replace('_', ' ')}
    </span>
  );
}

function Stars({ value, onChange }: { value: number; onChange?: (rating: number) => void }) {
  return (
    <div className="flex items-center gap-1">
      {[1, 2, 3, 4, 5].map((star) => (
        <button
          key={star}
          type="button"
          disabled={!onChange}
          onClick={() => onChange?.(star)}
          aria-label={`${star} star${star === 1 ? '' : 's'}`}
          className={onChange ? 'cursor-pointer' : 'cursor-default'}
        >
          <Star
            className={`w-4 h-4 ${
              star <= value ? 'fill-amber-400 text-amber-400' : 'text-[#57605F]'
            }`}
          />
        </button>
      ))}
    </div>
  );
}

const inputClass =
  'w-full rounded-lg border border-[#32383B] bg-[#111A1E] px-3 py-2 text-xs text-[#F2F6F8] outline-none focus:border-[#1CD4C6]';

export function UserProfileExtras({ bookings }: { bookings: BookingRecord[] }) {
  const { notify } = useToast();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [contact, setContact] = useState<EmergencyContact | null>(null);
  const [contactForm, setContactForm] = useState({
    contactName: '',
    relationship: 'Family',
    phone: '',
    alternatePhone: '',
    notes: '',
  });

  const [feedbackRows, setFeedbackRows] = useState<FeedbackRow[]>([]);
  const [eligible, setEligible] = useState<EligibleBooking[]>([]);
  const [ratingBookingId, setRatingBookingId] = useState('');
  const [rating, setRating] = useState(5);
  const [ratingComment, setRatingComment] = useState('');

  const [reports, setReports] = useState<SupportReportRow[]>([]);
  const [ticketForm, setTicketForm] = useState({
    category: 'booking_issue',
    priority: 'medium',
    subject: '',
    description: '',
    bookingId: '',
  });
  const [openThreadId, setOpenThreadId] = useState<number | null>(null);
  const [threadMessages, setThreadMessages] = useState<SupportMessageRow[]>([]);
  const [replyBody, setReplyBody] = useState('');

  const [disputes, setDisputes] = useState<DisputeRow[]>([]);
  const [disputeForm, setDisputeForm] = useState({
    bookingId: '',
    category: 'charge_disagreement',
    description: '',
  });

  const [modifications, setModifications] = useState<ModificationRow[]>([]);
  const [modForm, setModForm] = useState({
    bookingId: '',
    startTime: '',
    endTime: '',
    reason: '',
  });

  const [notifications, setNotifications] = useState<NotificationRow[]>([]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [contactRes, fbRes, eligibleRes, reportRes, disputeRes, modRes, notifRes] =
        await Promise.all([
          apiRequest<{ contact: EmergencyContact | null }>('/api/me/emergency-contact'),
          apiRequest<{ feedback: FeedbackRow[] }>('/api/me/feedback'),
          apiRequest<{ eligible: EligibleBooking[] }>('/api/feedback/eligible'),
          apiRequest<{ reports: SupportReportRow[] }>('/api/support-reports'),
          apiRequest<{ disputes: DisputeRow[] }>('/api/me/disputes'),
          apiRequest<{ requests: ModificationRow[] }>('/api/me/modification-requests'),
          apiRequest<{ notifications: NotificationRow[] }>('/api/notifications'),
        ]);

      setContact(contactRes.contact);
      if (contactRes.contact) {
        setContactForm({
          contactName: contactRes.contact.contactName,
          relationship: contactRes.contact.relationship,
          phone: contactRes.contact.phone,
          alternatePhone: contactRes.contact.alternatePhone || '',
          notes: contactRes.contact.notes || '',
        });
      }
      setFeedbackRows(fbRes.feedback);
      setEligible(eligibleRes.eligible);
      setReports(reportRes.reports);
      setDisputes(disputeRes.disputes);
      setModifications(modRes.requests);
      setNotifications(notifRes.notifications);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to load profile extras.', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const saveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('contact');
    try {
      const res = await apiRequest<{ contact: EmergencyContact }>('/api/me/emergency-contact', {
        method: 'PUT',
        body: contactForm,
      });
      setContact(res.contact);
      notify('Emergency contact saved.', 'success');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to save emergency contact.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const submitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ratingBookingId) {
      notify('Select a completed booking to rate.', 'error');
      return;
    }
    setBusy('feedback');
    try {
      await apiRequest('/api/feedback', {
        method: 'POST',
        body: { bookingId: Number(ratingBookingId), rating, comment: ratingComment },
      });
      notify('Thank you — your feedback is saved.', 'success');
      setRatingBookingId('');
      setRatingComment('');
      setRating(5);
      await loadAll();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to submit feedback.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const createTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('ticket');
    try {
      await apiRequest('/api/support-reports', {
        method: 'POST',
        body: {
          category: ticketForm.category,
          priority: ticketForm.priority,
          subject: ticketForm.subject,
          description: ticketForm.description,
          bookingId: ticketForm.bookingId ? Number(ticketForm.bookingId) : null,
        },
      });
      notify('Support ticket submitted.', 'success');
      setTicketForm({
        category: 'booking_issue',
        priority: 'medium',
        subject: '',
        description: '',
        bookingId: '',
      });
      await loadAll();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to submit support ticket.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const openThread = async (reportId: number) => {
    setOpenThreadId(reportId);
    setThreadMessages([]);
    try {
      const res = await apiRequest<{ messages: SupportMessageRow[] }>(
        `/api/support-reports/${reportId}/messages`
      );
      setThreadMessages(res.messages);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to load ticket conversation.', 'error');
    }
  };

  const sendReply = async (reportId: number) => {
    if (replyBody.trim().length < 2) return;
    setBusy(`reply-${reportId}`);
    try {
      await apiRequest(`/api/support-reports/${reportId}/messages`, {
        method: 'POST',
        body: { body: replyBody },
      });
      setReplyBody('');
      await openThread(reportId);
      await loadAll();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to reply.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const raiseDispute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disputeForm.bookingId) {
      notify('Select the booking this dispute is about.', 'error');
      return;
    }
    setBusy('dispute');
    try {
      await apiRequest(`/api/bookings/${disputeForm.bookingId}/disputes`, {
        method: 'POST',
        body: { category: disputeForm.category, description: disputeForm.description },
      });
      notify('Dispute submitted for manager review.', 'success');
      setDisputeForm({ bookingId: '', category: 'charge_disagreement', description: '' });
      await loadAll();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to raise dispute.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const requestModification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modForm.bookingId) {
      notify('Select an eligible booking.', 'error');
      return;
    }
    setBusy('mod');
    try {
      await apiRequest(`/api/bookings/${modForm.bookingId}/modification-requests`, {
        method: 'POST',
        body: {
          startTime: new Date(modForm.startTime).toISOString(),
          endTime: new Date(modForm.endTime).toISOString(),
          reason: modForm.reason,
        },
      });
      notify('Modification request sent to the facility manager.', 'success');
      setModForm({ bookingId: '', startTime: '', endTime: '', reason: '' });
      await loadAll();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to request modification.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const markAllRead = async () => {
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST' });
      await loadAll();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to update notifications.', 'error');
    }
  };

  const eligibleBookings = bookings.filter((booking) =>
    ['pending_payment', 'confirmed'].includes(booking.status)
  );
  const unread = notifications.filter((row) => !row.isRead).length;

  return (
    <div className="space-y-6">
      <SectionHeader
        subtitle="Emergency contact, parking feedback, support tickets, disputes and change requests."
      />

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Emergency contact */}
        <SurfaceCard className="slotix-panel p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Phone className="w-4 h-4 text-[#1CD4C6]" />
            <h2 className="text-sm font-semibold text-[#F2F6F8]">Emergency contact</h2>
            {contact && (
              <span className="ml-auto text-[11px] text-[#8B9BA3]">
                Updated {formatDateTime(contact.updatedAt)}
              </span>
            )}
          </div>
          <p className="text-xs text-[#8B9BA3]">
            Shared only with the managers of the facility where you are parked, and with platform
            admins.
          </p>
          <form onSubmit={saveContact} className="grid gap-2 sm:grid-cols-2">
            <input
              className={inputClass}
              placeholder="Contact name"
              value={contactForm.contactName}
              onChange={(e) => setContactForm({ ...contactForm, contactName: e.target.value })}
              required
            />
            <input
              className={inputClass}
              placeholder="Relationship"
              value={contactForm.relationship}
              onChange={(e) => setContactForm({ ...contactForm, relationship: e.target.value })}
              required
            />
            <input
              className={inputClass}
              placeholder="Phone number"
              value={contactForm.phone}
              onChange={(e) => setContactForm({ ...contactForm, phone: e.target.value })}
              required
            />
            <input
              className={inputClass}
              placeholder="Alternate phone (optional)"
              value={contactForm.alternatePhone}
              onChange={(e) =>
                setContactForm({ ...contactForm, alternatePhone: e.target.value })
              }
            />
            <textarea
              className={`${inputClass} sm:col-span-2`}
              placeholder="Medical notes or instructions (optional)"
              rows={2}
              value={contactForm.notes}
              onChange={(e) => setContactForm({ ...contactForm, notes: e.target.value })}
            />
            <div className="sm:col-span-2">
              <ActionButton type="submit" size="sm" disabled={busy === 'contact'}>
                {busy === 'contact' ? 'Saving…' : contact ? 'Update contact' : 'Save contact'}
              </ActionButton>
            </div>
          </form>
        </SurfaceCard>

        {/* Feedback */}
        <SurfaceCard className="slotix-panel p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Star className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-[#F2F6F8]">Rate a completed session</h2>
          </div>
          <form onSubmit={submitFeedback} className="space-y-2">
            <select
              className={inputClass}
              value={ratingBookingId}
              onChange={(e) => setRatingBookingId(e.target.value)}
              disabled={eligible.length === 0}
              aria-label="Completed booking to rate"
            >
              <option value="">
                {loading
                  ? 'Loading completed sessions…'
                  : eligible.length === 0
                    ? 'No completed sessions are awaiting feedback'
                    : 'Select a completed booking…'}
              </option>
              {eligible.map((row) => (
                <option key={row.bookingId} value={row.bookingId}>
                  {row.bookingRef} · {row.locationName} · {row.slotCode} · {row.plateNumber}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-3">
              <Stars value={rating} onChange={setRating} />
              <span className="text-xs text-[#8B9BA3]">{rating} / 5</span>
            </div>
            <textarea
              className={inputClass}
              rows={3}
              maxLength={1000}
              placeholder="Tell us about your parking experience (optional)"
              value={ratingComment}
              onChange={(e) => setRatingComment(e.target.value)}
              aria-label="Feedback comment"
            />
            <p className="text-[11px] text-[#5C6D75]">
              Feedback opens once a parking session is completed.
            </p>
            <ActionButton
              type="submit"
              size="sm"
              disabled={busy === 'feedback' || !ratingBookingId}
            >
              {busy === 'feedback' ? 'Submitting…' : 'Submit feedback'}
            </ActionButton>
          </form>

          <div className="border-t border-[#222A2E] pt-3 space-y-2">
            <h3 className="text-xs font-semibold text-[#DCE6E9]">Your previous feedback</h3>
            {feedbackRows.length === 0 ? (
              <p className="text-xs text-[#8B9BA3]">No feedback submitted yet.</p>
            ) : (
              <ul className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {feedbackRows.map((row) => (
                  <li key={row.id} className="rounded-lg bg-[#111A1E] border border-[#222A2E] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <Stars value={row.rating} />
                      <span className="text-[11px] text-[#8B9BA3]">
                        {formatDateTime(row.createdAt)}
                      </span>
                    </div>
                    <p className="text-xs text-[#DCE6E9] mt-1">{row.locationName} · {row.bookingRef}</p>
                    {row.comment && <p className="text-xs text-[#8B9BA3] mt-1">{row.comment}</p>}
                    {row.adminNotes && (
                      <p className="text-xs text-emerald-300 mt-1.5">
                        <span className="font-semibold">Facility response:</span> {row.adminNotes}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </SurfaceCard>
      </div>

      {/* Support tickets */}
      <SurfaceCard className="slotix-panel p-5 space-y-4">
        <div className="flex items-center gap-2">
          <LifeBuoy className="w-4 h-4 text-[#1CD4C6]" />
          <h2 className="text-sm font-semibold text-[#F2F6F8]">Help & support</h2>
          <span className="ml-auto text-[11px] text-[#8B9BA3]">{reports.length} ticket(s)</span>
        </div>

        <form onSubmit={createTicket} className="grid gap-2 lg:grid-cols-4">
          <select
            className={inputClass}
            value={ticketForm.category}
            onChange={(e) => setTicketForm({ ...ticketForm, category: e.target.value })}
          >
            <option value="booking_issue">Booking issue</option>
            <option value="payment_issue">Payment issue</option>
            <option value="facility_issue">Facility issue</option>
            <option value="entry_exit">Entry / exit issue</option>
            <option value="other">Other</option>
          </select>
          <select
            className={inputClass}
            value={ticketForm.priority}
            onChange={(e) => setTicketForm({ ...ticketForm, priority: e.target.value })}
          >
            <option value="low">Low priority</option>
            <option value="medium">Medium priority</option>
            <option value="high">High priority</option>
          </select>
          <select
            className={inputClass}
            value={ticketForm.bookingId}
            onChange={(e) => setTicketForm({ ...ticketForm, bookingId: e.target.value })}
          >
            <option value="">No booking reference</option>
            {bookings.map((booking) => (
              <option key={booking.id} value={booking.id}>
                {booking.bookingRef}
              </option>
            ))}
          </select>
          <input
            className={inputClass}
            placeholder="Subject"
            value={ticketForm.subject}
            onChange={(e) => setTicketForm({ ...ticketForm, subject: e.target.value })}
            required
          />
          <textarea
            className={`${inputClass} lg:col-span-4`}
            rows={2}
            placeholder="Describe the issue"
            value={ticketForm.description}
            onChange={(e) => setTicketForm({ ...ticketForm, description: e.target.value })}
            required
          />
          <div className="lg:col-span-4">
            <ActionButton type="submit" size="sm" disabled={busy === 'ticket'}>
              Submit ticket
            </ActionButton>
          </div>
        </form>

        {reports.length === 0 ? (
          <p className="text-xs text-[#8B9BA3]">No support tickets yet.</p>
        ) : (
          <div className="space-y-2">
            {reports.map((report) => (
              <div key={report.id} className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[11px] text-[#1CD4C6]">{report.reportRef}</span>
                  <span className="text-xs font-medium text-[#F2F6F8]">{report.subject}</span>
                  <StatusChip status={report.status} />
                  <span className="ml-auto text-[11px] text-[#8B9BA3]">
                    {formatDateTime(report.createdAt)}
                  </span>
                </div>
                <p className="text-xs text-[#8B9BA3] mt-1">{report.description}</p>
                {report.resolutionNotes && (
                  <p className="text-xs text-emerald-300 mt-1">
                    Resolution: {report.resolutionNotes}
                  </p>
                )}
                <div className="mt-2">
                  <button
                    type="button"
                    onClick={() =>
                      openThreadId === report.id ? setOpenThreadId(null) : void openThread(report.id)
                    }
                    className="inline-flex items-center gap-1.5 text-[11px] text-[#1CD4C6] cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    {openThreadId === report.id ? 'Hide conversation' : 'Conversation'}
                  </button>
                </div>
                {openThreadId === report.id && (
                  <div className="mt-2 space-y-2 border-t border-[#222A2E] pt-2">
                    {threadMessages.length === 0 ? (
                      <p className="text-[11px] text-[#8B9BA3]">No replies yet.</p>
                    ) : (
                      threadMessages.map((message) => (
                        <div key={message.id} className="text-xs">
                          <span className="text-[#1CD4C6] font-medium">{message.authorName}</span>
                          <span className="text-[#8B9BA3]">
                            {' '}
                            · {formatDateTime(message.createdAt)}
                          </span>
                          <p className="text-[#DCE6E9]">{message.body}</p>
                        </div>
                      ))
                    )}
                    {report.status !== 'closed' && (
                      <div className="flex gap-2">
                        <input
                          className={inputClass}
                          placeholder="Write a reply…"
                          value={replyBody}
                          onChange={(e) => setReplyBody(e.target.value)}
                        />
                        <ActionButton
                          size="sm"
                          disabled={busy === `reply-${report.id}`}
                          onClick={() => void sendReply(report.id)}
                        >
                          Send
                        </ActionButton>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </SurfaceCard>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Disputes */}
        <SurfaceCard className="slotix-panel p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-[#F2F6F8]">Booking disputes</h2>
          </div>
          <form onSubmit={raiseDispute} className="space-y-2">
            <select
              className={inputClass}
              value={disputeForm.bookingId}
              onChange={(e) => setDisputeForm({ ...disputeForm, bookingId: e.target.value })}
            >
              <option value="">Select a booking…</option>
              {bookings.map((booking) => (
                <option key={booking.id} value={booking.id}>
                  {booking.bookingRef} · {booking.locationName}
                </option>
              ))}
            </select>
            <select
              className={inputClass}
              value={disputeForm.category}
              onChange={(e) => setDisputeForm({ ...disputeForm, category: e.target.value })}
            >
              <option value="charge_disagreement">Charge disagreement</option>
              <option value="wrong_slot">Wrong slot</option>
              <option value="entry_exit_issue">Entry / exit issue</option>
              <option value="facility_issue">Facility issue</option>
              <option value="other">Other</option>
            </select>
            <textarea
              className={inputClass}
              rows={2}
              placeholder="Describe what went wrong (at least 10 characters)"
              value={disputeForm.description}
              onChange={(e) => setDisputeForm({ ...disputeForm, description: e.target.value })}
              required
            />
            <ActionButton type="submit" size="sm" variant="secondary" disabled={busy === 'dispute'}>
              Raise dispute
            </ActionButton>
          </form>
          <div className="space-y-2">
            {disputes.length === 0 ? (
              <p className="text-xs text-[#8B9BA3]">No disputes raised.</p>
            ) : (
              disputes.map((dispute) => (
                <div
                  key={dispute.id}
                  className="rounded-lg bg-[#111A1E] border border-[#222A2E] p-3 space-y-1"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] text-[#1CD4C6]">
                      {dispute.disputeRef}
                    </span>
                    <StatusChip status={dispute.status} />
                    <span className="ml-auto text-[11px] text-[#8B9BA3]">
                      {formatDateTime(dispute.createdAt)}
                    </span>
                  </div>
                  <p className="text-xs text-[#8B9BA3]">
                    {dispute.bookingRef} · {dispute.locationName} ·{' '}
                    {dispute.category.replace(/_/g, ' ')}
                  </p>
                  {dispute.resolutionNotes && (
                    <p className="text-xs text-emerald-300">Manager: {dispute.resolutionNotes}</p>
                  )}
                </div>
              ))
            )}
          </div>
        </SurfaceCard>

        {/* Modification requests */}
        <SurfaceCard className="slotix-panel p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Timer className="w-4 h-4 text-[#1CD4C6]" />
            <h2 className="text-sm font-semibold text-[#F2F6F8]">Change a booking</h2>
          </div>
          <p className="text-xs text-[#8B9BA3]">
            Upcoming and confirmed bookings can be changed. A manager validates availability before
            approving.
          </p>
          <form onSubmit={requestModification} className="space-y-2">
            <select
              className={inputClass}
              value={modForm.bookingId}
              onChange={(e) => setModForm({ ...modForm, bookingId: e.target.value })}
            >
              <option value="">Select an upcoming booking…</option>
              {eligibleBookings.map((booking) => (
                <option key={booking.id} value={booking.id}>
                  {booking.bookingRef} · {booking.locationName}
                </option>
              ))}
            </select>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="datetime-local"
                className={inputClass}
                value={modForm.startTime}
                onChange={(e) => setModForm({ ...modForm, startTime: e.target.value })}
                required
              />
              <input
                type="datetime-local"
                className={inputClass}
                value={modForm.endTime}
                onChange={(e) => setModForm({ ...modForm, endTime: e.target.value })}
                required
              />
            </div>
            <input
              className={inputClass}
              placeholder="Reason for the change (optional)"
              value={modForm.reason}
              onChange={(e) => setModForm({ ...modForm, reason: e.target.value })}
            />
            <ActionButton type="submit" size="sm" variant="secondary" disabled={busy === 'mod'}>
              Request change
            </ActionButton>
          </form>
          <div className="space-y-2">
            {modifications.length === 0 ? (
              <p className="text-xs text-[#8B9BA3]">No change requests yet.</p>
            ) : (
              modifications.map((request) => (
                <div
                  key={request.id}
                  className="rounded-lg bg-[#111A1E] border border-[#222A2E] p-3 space-y-1"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] text-[#1CD4C6]">
                      {request.bookingRef}
                    </span>
                    <StatusChip status={request.status} />
                    <span className="ml-auto text-[11px] text-[#8B9BA3]">
                      {formatDateTime(request.requestedStartTime)} →{' '}
                      {formatDateTime(request.requestedEndTime)}
                    </span>
                  </div>
                  {request.reviewNotes && (
                    <p className="text-xs text-[#8B9BA3]">Manager: {request.reviewNotes}</p>
                  )}
                </div>
              ))
            )}
          </div>
        </SurfaceCard>
      </div>

      {/* Notifications */}
      <SurfaceCard className="slotix-panel p-5 space-y-3">
        <div className="flex items-center gap-2">
          {unread > 0 ? (
            <Bell className="w-4 h-4 text-[#1CD4C6]" />
          ) : (
            <BellOff className="w-4 h-4 text-[#8B9BA3]" />
          )}
          <h2 className="text-sm font-semibold text-[#F2F6F8]">Notifications</h2>
          <span className="text-[11px] text-[#8B9BA3]">{unread} unread</span>
          {unread > 0 && (
            <button
              type="button"
              onClick={() => void markAllRead()}
              className="ml-auto text-[11px] text-[#1CD4C6] cursor-pointer"
            >
              Mark all as read
            </button>
          )}
        </div>
        {notifications.length === 0 ? (
          <p className="text-xs text-[#8B9BA3]">No notifications yet.</p>
        ) : (
          <ul className="space-y-2 max-h-64 overflow-y-auto pr-1">
            {notifications.map((row) => (
              <li
                key={row.id}
                className={`rounded-lg border p-3 ${
                  row.isRead
                    ? 'bg-[#111A1E] border-[#222A2E]'
                    : 'bg-[#1CD4C6]/5 border-[#1CD4C6]/30'
                }`}
              >
                <div className="flex items-center gap-2">
                  <CheckCircle2
                    className={`w-3.5 h-3.5 ${row.isRead ? 'text-[#57605F]' : 'text-[#1CD4C6]'}`}
                  />
                  <span className="text-xs font-medium text-[#F2F6F8]">{row.title}</span>
                  <span className="ml-auto text-[11px] text-[#8B9BA3]">
                    {formatDateTime(row.createdAt)}
                  </span>
                </div>
                {row.body && <p className="text-xs text-[#8B9BA3] mt-1 ml-5">{row.body}</p>}
              </li>
            ))}
          </ul>
        )}
      </SurfaceCard>
    </div>
  );
}
