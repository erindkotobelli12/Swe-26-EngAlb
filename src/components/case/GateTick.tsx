"use client";
import { useState } from "react";
import { CheckSquare, Loader2, Square } from "lucide-react";
import { signOffGateAction } from "@/server/actions/validation";
import { useServerAction } from "@/components/ui/actions";
import { Dialog } from "@/components/ui/overlays";
import { buttonClass, cn } from "@/components/ui/primitives";

/**
 * Technical Lead tick for one readiness check. An open check can be marked done with a short note; a check marked done
 * by a tick can be undone. Checks already done by the records need no tick.
 */
export function GateTick({ employeeId, gateId, label, status, signedOffBy }: { employeeId: string; gateId: string; label: string; status: string; signedOffBy?: string | null }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const { pending, run } = useServerAction();
  const done = status === "SATISFIED";
  if (done && !signedOffBy) return null;
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setNote(""); }}
      title={done ? `Undo "${label}"?` : `Mark "${label}" as done`}
      description={done ? "The check goes back to what the records show. Your note is saved as evidence." : "You are confirming this check yourself. Your note is saved as evidence with your name, and audited."}
      trigger={
        <button type="button" role="checkbox" aria-checked={done} aria-label={done ? `Undo: ${label}` : `Mark done: ${label}`} data-testid={`tick-${gateId}`}
          className={cn(buttonClass(done ? "ghost" : "secondary", "sm"), "shrink-0")}>
          {done ? <CheckSquare size={15} className="text-emerald-600" /> : <Square size={15} />}{done ? "Undo" : "Mark done"}
        </button>
      }
      footer={<>
        <button type="button" className={buttonClass("secondary")} onClick={() => setOpen(false)}>Cancel</button>
        <button type="button" data-testid={`tick-${gateId}-confirm`} disabled={note.trim().length < 3 || pending} className={buttonClass("primary")}
          onClick={() => run(() => signOffGateAction({ employeeId, gateId, done: !done, note: note.trim() }), { onDone: () => { setOpen(false); setNote(""); } })}>
          {pending && <Loader2 size={15} className="animate-spin" />}{done ? "Undo" : "Mark done"}
        </button>
      </>}>
      <label className="label" htmlFor={`tick-note-${gateId}`}>{done ? "Why undo it" : "How you know it's done"}</label>
      <textarea id={`tick-note-${gateId}`} aria-label="Sign-off note" className="field min-h-[80px]" value={note} onChange={(e) => setNote(e.target.value)}
        placeholder={done ? "e.g. Ticked by mistake" : "e.g. Watched them run the release check on their own today"} />
    </Dialog>
  );
}
