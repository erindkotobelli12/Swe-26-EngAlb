"use client";
import { useState } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { updateAccessStatusAction } from "@/server/actions/access";
import { useServerAction } from "@/components/ui/actions";
import { Dialog } from "@/components/ui/overlays";
import { buttonClass } from "@/components/ui/primitives";
import { ACCESS_STATUS_LABEL } from "@/lib/labels";

const OPTIONS = ["REQUESTED", "APPROVAL_PENDING", "APPROVED", "PROVISIONED", "REJECTED"] as const;

/** Record how an access request stands now, and who handles the next step. "Working" is confirmed by the employee. */
export function AccessUpdateButton({ accessId, application, status, owner, employeeName }: { accessId: string; application: string; status: string; owner: string | null; employeeName: string }) {
  const [open, setOpen] = useState(false);
  const [next, setNext] = useState<string>(status === "REQUESTED" || status === "NOT_REQUESTED" ? "PROVISIONED" : status === "APPROVAL_PENDING" ? "PROVISIONED" : status);
  const [who, setWho] = useState(owner ?? "");
  const [note, setNote] = useState("");
  const { pending, run } = useServerAction();
  return (
    <Dialog open={open} onOpenChange={setOpen} title={`Update ${application}`} description={`Record where ${employeeName}'s access stands now. It is saved as evidence. When it is set up, ${employeeName} confirms it works.`}
      trigger={<button type="button" data-testid={`update-access-${application}`} className={buttonClass("secondary", "sm")}><KeyRound size={14} />Update access</button>}
      footer={<>
        <button type="button" className={buttonClass("secondary")} onClick={() => setOpen(false)}>Cancel</button>
        <button type="button" data-testid="save-access" disabled={note.trim().length < 3 || pending} className={buttonClass("primary")}
          onClick={() => run(() => updateAccessStatusAction({ accessId, status: next, owner: who.trim() || undefined, note }), { success: `${application} updated.`, onDone: () => { setOpen(false); setNote(""); } })}>
          {pending && <Loader2 size={15} className="animate-spin" />}Save
        </button>
      </>}>
      <div className="grid gap-4">
        <div>
          <label className="label" htmlFor={`acc-status-${accessId}`}>Status now</label>
          <select id={`acc-status-${accessId}`} className="field" value={next} onChange={(e) => setNext(e.target.value)}>
            {OPTIONS.map((o) => <option key={o} value={o}>{ACCESS_STATUS_LABEL[o]}</option>)}
          </select>
          <p className="mt-1 text-xs text-subtle">“Working” is set only when {employeeName} confirms a successful login.</p>
        </div>
        <div>
          <label className="label" htmlFor={`acc-owner-${accessId}`}>Who handles the next step</label>
          <input id={`acc-owner-${accessId}`} className="field" value={who} onChange={(e) => setWho(e.target.value)} placeholder="e.g. Access support (service desk team)" />
        </div>
        <div>
          <label className="label" htmlFor={`acc-note-${accessId}`}>What changed</label>
          <textarea id={`acc-note-${accessId}`} className="field min-h-[80px]" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Account created by the service desk today" />
        </div>
      </div>
    </Dialog>
  );
}
