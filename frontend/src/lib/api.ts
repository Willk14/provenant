import { AUTH_MODE, authHeaders } from "./auth";
import { identityHeaders } from "./identity";
import type {
  BBox,
  CovenantAdjustment,
  CovenantPeriodInput,
  CovenantRun,
  CovenantStress,
  StressDriver,
  DocumentSummary,
  Field,
  FieldName,
  AiAgents,
  AiUsage,
  ContractChat,
  ContractDraft,
  DraftKind,
  LegalFinding,
  Inbox,
  InboxItem,
  Me,
  Member,
  LegalIndexState,
  LegalPlaybook,
  LegalQuestion,
  LegalReview,
  LegalReviewSummary,
  LegalSearchHit,
  Schedule,
  TrialBalanceSummary,
} from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const identity = AUTH_MODE === "supabase" ? (await authHeaders()) ?? {} : identityHeaders();
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: { ...identity, ...(init.headers ?? {}) },
    cache: "no-store",
  });
  if (!response.ok) {
    let detail = response.statusText;
    try {
      const body = await response.json();
      detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch {
      // non-JSON error body: keep the status text
    }
    throw new ApiError(response.status, detail);
  }
  if (response.status === 204) return undefined as T; // e.g. linking a lease: nothing to read back
  const type = response.headers.get("content-type") ?? "";
  return (type.includes("application/json") ? response.json() : response.arrayBuffer()) as Promise<T>;
}

function json(body: unknown): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

export const api = {
  /** Any endpoint, with identity headers and error handling (used by feature modules like lib/tax). */
  raw: <T,>(path: string, init: RequestInit = {}) => call<T>(path, init),
  documents: () => call<DocumentSummary[]>("/documents"),
  document: (id: string) => call<DocumentSummary>(`/documents/${id}`),
  pdf: (id: string) => call<ArrayBuffer>(`/documents/${id}/file`),
  /** With `amends`, the file is an amendment to that lease. */
  upload: (file: File, amends?: string, kind: "lease" | "credit_agreement" = "lease") => {
    const form = new FormData();
    form.append("file", file);
    if (amends) form.append("amends", amends);
    else form.append("kind", kind);
    return call<DocumentSummary>("/documents", { method: "POST", body: form });
  },
  reviewQueue: () => call<Field[]>("/review-queue"),
  review: (fieldId: string, action: "approved" | "corrected" | "rejected", correctedValue?: string) =>
    call<Field>(
      `/fields/${fieldId}/review`,
      json(action === "corrected" ? { action, corrected_value: correctedValue } : { action }),
    ),
  enterField: (documentId: string, name: FieldName, value: string, page: number, bbox: BBox) =>
    call<Field>(`/documents/${documentId}/fields`, json({ name, value, page, bbox })),
  enterInput: (documentId: string, name: FieldName, value: string, basis: string) =>
    call<Field>(`/documents/${documentId}/inputs`, json({ name, value, basis })),
  schedule: (id: string) => call<Schedule>(`/documents/${id}/lease-schedule`),
  workbook: (id: string) => call<ArrayBuffer>(`/documents/${id}/lease-schedule.xlsx`),
  trialBalances: (id: string) => call<TrialBalanceSummary[]>(`/documents/${id}/trial-balances`),
  uploadTrialBalance: (id: string, file: File, periodEnd: string) => {
    const form = new FormData();
    form.append("file", file);
    form.append("period_end", periodEnd);
    return call<TrialBalanceSummary>(`/documents/${id}/trial-balances`, { method: "POST", body: form });
  },
  deleteTrialBalance: (tbId: string) => call<ArrayBuffer>(`/trial-balances/${tbId}`, { method: "DELETE" }),
  covenants: (id: string, asOf?: string) =>
    call<CovenantRun>(`/documents/${id}/covenants${asOf ? `?as_of=${asOf}` : ""}`),
  savePeriodInput: (id: string, periodEnd: string, body: { revolver_drawn: string | null; delivered_on: string | null; basis: string }) =>
    call<CovenantPeriodInput>(`/documents/${id}/covenants/periods/${periodEnd}`, { ...json(body), method: "PUT" }),
  confirmPeriodInput: (id: string, periodEnd: string) =>
    call<CovenantPeriodInput>(`/documents/${id}/covenants/periods/${periodEnd}/confirm`, { method: "POST" }),
  covenantStress: (id: string, body: Record<StressDriver, string> & { period_end: string; down: string }) =>
    call<CovenantStress>(`/documents/${id}/covenants/stress`, json(body)),
  addCovenantAdjustment: (id: string, body: {
    kind: CovenantAdjustment["kind"]; clause: string; basis: string; quarter_end?: string; label?: string;
    amount?: string; capped?: boolean; lease_document_id?: string;
  }) => call<CovenantAdjustment>(`/documents/${id}/covenants/adjustments`, json(body)),
  approveCovenantAdjustment: (id: string, adjustmentId: string) =>
    call<CovenantAdjustment>(`/documents/${id}/covenants/adjustments/${adjustmentId}/approve`, { method: "POST" }),
  deleteCovenantAdjustment: (id: string, adjustmentId: string) =>
    call<void>(`/documents/${id}/covenants/adjustments/${adjustmentId}`, { method: "DELETE" }),
  legalPlaybook: () => call<LegalPlaybook>("/legal/playbook"),
  saveLegalPlaybook: (positions: Record<string, string>) =>
    call<LegalPlaybook>("/legal/playbook", { ...json({ positions }), method: "PUT" }),
  legalIndex: () => call<LegalIndexState>("/legal/index"),
  buildLegalIndex: () => call<LegalIndexState>("/legal/index", { method: "POST" }),
  searchContracts: (query: string, documentId?: string) =>
    call<LegalSearchHit[]>("/legal/search", json({ query, document_id: documentId ?? null })),
  legalReviews: (id: string) => call<LegalReviewSummary[]>(`/documents/${id}/reviews`),
  legalReview: (id: string, reviewId: string) => call<LegalReview>(`/documents/${id}/reviews/${reviewId}`),
  startLegalReview: (id: string) => call<LegalReview>(`/documents/${id}/reviews`, { method: "POST" }),
  decideLegalFinding: (id: string, reviewId: string, findingId: string, decision: "accepted" | "rejected", note: string) =>
    call<LegalFinding>(`/documents/${id}/reviews/${reviewId}/findings/${findingId}`, {
      ...json({ decision, note }), method: "PUT",
    }),
  askLegalQuestion: (id: string, reviewId: string, question: string) =>
    call<LegalQuestion>(`/documents/${id}/reviews/${reviewId}/questions`, json({ question })),
  aiAgents: () => call<AiAgents>("/ai/agents"),
  me: () => call<Me>("/me"),
  inbox: () => call<Inbox>("/inbox"),
  inboxFile: (id: string) => call<ArrayBuffer>(`/inbox/${id}/file`),
  fileInboxItem: (id: string, kind: "lease" | "credit_agreement") => call<InboxItem>(`/inbox/${id}/file`, json({ kind })),
  dismissInboxItem: (id: string) => call<InboxItem>(`/inbox/${id}/dismiss`, { method: "POST" }),
  setNotifications: (notify: boolean) => call<Me>("/me/notifications", { ...json({ notify }), method: "PUT" }),
  members: () => call<Member[]>("/members"),
  inviteMember: (email: string, roles: string[]) =>
    call<{ member: Member; email_sent: boolean }>("/members", json({ email, roles })),
  aiUsage: () => call<AiUsage>("/ai/runs?limit=1"),
  contractChats: (id: string) => call<ContractChat[]>(`/documents/${id}/chats`),
  startContractChat: (id: string, message: string) => call<ContractChat>(`/documents/${id}/chats`, json({ message })),
  sendChatMessage: (id: string, chatId: string, message: string) =>
    call<ContractChat>(`/documents/${id}/chats/${chatId}/messages`, json({ message })),
  contractDrafts: (id: string) => call<ContractDraft[]>(`/documents/${id}/drafts`),
  startContractDraft: (id: string, kind: DraftKind, instructions: string) =>
    call<ContractDraft>(`/documents/${id}/drafts`, json({ kind, instructions })),
  editContractDraft: (id: string, draftId: string, title: string, paragraphs: string[]) =>
    call<ContractDraft>(`/documents/${id}/drafts/${draftId}`, { ...json({ title, paragraphs }), method: "PUT" }),
  decideContractDraft: (id: string, draftId: string, decision: "approved" | "returned", note: string) =>
    call<ContractDraft>(`/documents/${id}/drafts/${draftId}/decision`, json({ decision, note })),
  verifyLog: () => call<{ intact: boolean; events: number }>("/review-log/verify"),
};
