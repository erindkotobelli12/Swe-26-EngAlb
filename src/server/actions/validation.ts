"use server";
import { revalidatePath } from "next/cache";
import { recordValidation, ValidationSchema } from "@/modules/validation/recordValidation";
import { signOffGate, SignoffSchema } from "@/modules/readiness/signoff";
import { GATE_LABEL } from "@/domain/types";
import { getPrincipal, toResult, type ActionResult } from "@/server/principal";

export async function recordValidationAction(input: unknown): Promise<ActionResult<string>> {
  return toResult(async () => {
    await recordValidation(ValidationSchema.parse(input), await getPrincipal());
    revalidatePath("/", "layout");
    return "Validation decision recorded.";
  });
}

export async function signOffGateAction(input: unknown): Promise<ActionResult<string>> {
  return toResult(async () => {
    const parsed = SignoffSchema.parse(input);
    await signOffGate(parsed, await getPrincipal());
    revalidatePath("/", "layout");
    return parsed.done ? `"${GATE_LABEL[parsed.gateId]}" marked done.` : `Sign-off of "${GATE_LABEL[parsed.gateId]}" undone.`;
  });
}
