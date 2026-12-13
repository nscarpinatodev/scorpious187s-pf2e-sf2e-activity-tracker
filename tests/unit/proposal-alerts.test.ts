import { describe, expect, it } from "vitest";
import { proposalChanges } from "../../src/adapters/authority.ts";
import { CALENDAR_PROPOSAL_FLAG, MODULE_ID, PROPOSAL_FLAG_KEYS } from "../../src/constants.ts";

/**
 * What an actor update did to the proposal slots: used to tell a GM that a player's request or
 * downtime plan arrived, and a player that theirs was answered. The actor and the update data are
 * plain objects here (MOCKS of Foundry's `updateActor` hook arguments).
 */

const actor = (flags: Record<string, unknown>) => ({ flags: { [MODULE_ID]: flags } });
const update = (flags: Record<string, unknown>) => ({ flags: { [MODULE_ID]: flags } });

describe("proposalChanges", () => {
  it("reports a downtime plan that was just written", () => {
    const plan = { id: "PLAN000000000001", days: ["n1", "n2"] };
    expect(proposalChanges(actor({ [CALENDAR_PROPOSAL_FLAG]: plan }), update({ [CALENDAR_PROPOSAL_FLAG]: plan }))).toEqual([{ slot: "calendar", state: "set", raw: plan }]);
  });

  it("reports an activity request by its mode", () => {
    const request = { id: "REQ0000000000001", activityId: "pf2e.craft" };
    const key = PROPOSAL_FLAG_KEYS.downtime;
    expect(proposalChanges(actor({ [key]: request }), update({ [key]: request }))).toEqual([{ slot: "downtime", state: "set", raw: request }]);
  });

  it("reports a slot that was emptied, in either of Foundry's removal forms", () => {
    expect(proposalChanges(actor({}), update({ [`-=${CALENDAR_PROPOSAL_FLAG}`]: null }))).toEqual([{ slot: "calendar", state: "cleared", raw: null }]);
    expect(proposalChanges(actor({}), update({ [`==${CALENDAR_PROPOSAL_FLAG}`]: null }))).toEqual([{ slot: "calendar", state: "cleared", raw: null }]);
    expect(proposalChanges(actor({}), update({ [`-=${PROPOSAL_FLAG_KEYS.exploration}`]: null }))).toEqual([{ slot: "exploration", state: "cleared", raw: null }]);
  });

  it("ignores updates that do not touch a proposal", () => {
    expect(proposalChanges(actor({ [CALENDAR_PROPOSAL_FLAG]: { id: "PLAN000000000001" } }), { name: "Kyra" })).toEqual([]);
    expect(proposalChanges(actor({}), update({ receipts: { a: 1 } }))).toEqual([]);
    expect(proposalChanges(actor({}), { flags: { other: { [CALENDAR_PROPOSAL_FLAG]: {} } } })).toEqual([]);
    expect(proposalChanges(actor({}), null)).toEqual([]);
  });
});
