"use client";
import { useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { recordValidationAction } from "@/server/actions/validation";
import { useServerAction } from "@/components/ui/actions";
import { buttonClass } from "@/components/ui/primitives";

const LEVELS = [["READY_WITH_SUPPORT", "Ready with support"], ["PARTIALLY_READY", "Partially ready"], ["INDEPENDENTLY_READY", "Independently ready (finishes onboarding)"]] as const;

/**
 * Technical Lead only. The decision is made with the readiness checks on this page in view. The comment is saved as the
 * evidence for the decision, so every validation stays traceable.
 */
export default function ValidationForm({ employeeId }: { employeeId: string }) {
  const { pending, run } = useServerAction();
  const [state, setState] = useState<"APPROVED" | "REJECTED" | "NEEDS_MORE_EVIDENCE">("APPROVED");
  const [level, setLevel] = useState<(typeof LEVELS)[number][0]>("INDEPENDENTLY_READY");
  const [comment, setComment] = useState("");

  return (
    <div className="space-y-3 text-sm" data-testid="validation-form">
      <div>
        <label className="label" htmlFor={`val-state-${employeeId}`}>Decision</label>
        <select id={`val-state-${employeeId}`} aria-label="Validation decision" value={state} onChange={(e) => setState(e.target.value as typeof state)} className="field">
          <option value="APPROVED">Approve a readiness level</option>
          <option value="NEEDS_MORE_EVIDENCE">Needs more evidence</option>
          <option value="REJECTED">Not ready</option>
        </select>
      </div>
      {state === "APPROVED" && (
        <div>
          <label className="label" htmlFor={`val-level-${employeeId}`}>Validated level</label>
          <select id={`val-level-${employeeId}`} aria-label="Validated level" value={level} onChange={(e) => setLevel(e.target.value as typeof level)} className="field">{LEVELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </div>
      )}
      <div>
        <label className="label" htmlFor={`val-comment-${employeeId}`}>Comment (required)</label>
        <textarea id={`val-comment-${employeeId}`} aria-label="Validation comment" value={comment} onChange={(e) => setComment(e.target.value)} rows={3} placeholder="What did you observe? What is still missing?" className="field" />
      </div>
      <button type="button" data-testid="record-validation" disabled={pending || comment.trim().length < 10} className={buttonClass("primary")}
        onClick={() => run(() => recordValidationAction({ employeeId, state, validatedLevel: state === "APPROVED" ? level : undefined, comment }), { onDone: () => setComment("") })}>
        {pending ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />}{pending ? "Recording…" : "Record validation decision"}
      </button>
      <p className="text-xs text-subtle">Your comment is saved as the evidence for this decision, with your name, and audited. AI cannot call this action.</p>
    </div>
  );
}
