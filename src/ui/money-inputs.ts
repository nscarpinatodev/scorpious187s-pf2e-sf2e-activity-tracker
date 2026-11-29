import { currency, moneyFieldNames, moneyFields, moneyFromFields } from "../domain/money.ts";

/** Field labels: the units' own abbreviations, which the systems do not translate either. */
const UNIT_LABEL: Readonly<Record<string, string>> = { gp: "gp", sp: "sp", cp: "cp", credits: "credits" };

/**
 * Number inputs for an amount in the world's currency: gp, sp and cp in PF2e, credits in SF2e.
 * `attr` is "name" for form fields, or a data attribute such as "data-f" for the template editor.
 */
export function moneyInputsHtml(copper = 0, attr = "name", cls = "pf2eam-dc-input"): string {
  const values = moneyFields(copper);
  return moneyFieldNames()
    .map((field) => `<label class="pf2eam-inline"><span>${UNIT_LABEL[field] ?? field}</span><input type="number" ${attr}="${field}" min="0" step="1" value="${values[field] ?? 0}" class="${cls}"></label>`)
    .join("");
}

/** The amount entered in the world currency's fields, in copper-equivalents. */
export function moneyFromForm(values: Readonly<Record<string, unknown>>): number {
  return moneyFromFields(values, currency());
}
