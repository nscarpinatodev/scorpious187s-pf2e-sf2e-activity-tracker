import {
  AttestationTracker,
  clearCalendarProposal,
  clearProposal,
  proposalChanges,
  readCalendarProposals,
  readProposals,
  userOwnsActor,
  writeCalendarProposal,
  writeProposal,
} from "./adapters/authority.ts";
import { postGmNotice, postResultCard } from "./adapters/cards.ts";
import { CalendarApp } from "./ui/calendar/calendar-app.ts";
import { evaluateEnvironment, localize, log, logError, newId, notify, readEnvironment } from "./adapters/foundry.ts";
import { snapshotRosters } from "./adapters/pf2e.ts";
import { PrivateNotesStore, WorldStateStore } from "./adapters/storage.ts";
import { worldTime } from "./adapters/time.ts";
import { executor } from "./adapters/executors.ts";
import { checks, dice, readings } from "./adapters/runtime.ts";
import { advanceWorldTime, secondsToNextDawn } from "./adapters/time-skip.ts";
import { cueWorkSounds, playWorkSoundCue } from "./adapters/work-sounds.ts";
import { registerSecretQueries, SecretStore } from "./adapters/secret-store.ts";
import { detectCompanions } from "./adapters/companions.ts";
import { readCheckMessage, resourceValue, spendResource } from "./adapters/check-requests.ts";
import { PlannerRegistry } from "./rules/planners.ts";
import { EXPLORATION_PLANNERS } from "./rules/exploration.ts";
import { DOWNTIME_PLANNERS, SF2E_PLANNERS } from "./rules/downtime-planners.ts";
import { customProject, customProjectActivity } from "./rules/project-planner.ts";
import { createApi } from "./api.ts";
import { ActivityController } from "./app/controller.ts";
import { isSupportedSystem, MODULE_ID, PROPOSAL_FLAG_KEYS, TEMPLATES } from "./constants.ts";
import { ActivityRegistry } from "./domain/registry.ts";
import { currencyOf, setCurrency } from "./domain/money.ts";
import { builtinActivities } from "./rules/builtin.ts";
import { eventsEvery, eventsTable } from "./settings.ts";
import { drawDowntimeEvent } from "./adapters/events.ts";
import { autoAcceptTrackOnly, calendarCheckTiming, playerVisibility, privateNotesIO, registerSettings, stateIO } from "./settings.ts";
import { registerSceneControl } from "./ui/launcher.ts";
import { ManagerApp } from "./ui/manager/manager-app.ts";
import { registerPartySheetButton } from "./ui/party-integration/party-sheet.ts";

/**
 * Entry point. Wires adapters to the domain and registers hooks. Hook names and signatures used
 * here (`init`, `setup`, `ready`, `updateActor`, `createActor`, `deleteActor`, `updateWorldTime`)
 * are documented in Foundry 14.371 client/hooks.mjs.
 */

const environment = { supported: false };
const planners = new PlannerRegistry();
const secrets = new SecretStore();
const registry = new ActivityRegistry();
const attestations = new AttestationTracker();
let controller: ActivityController | null = null;
let emitStatus: () => void = () => undefined;
let onChange: () => void = () => undefined;

/**
 * A request that sits on an actor is easy to miss, so say so: a GM is told when a player sends a
 * downtime plan or asks for an activity (unless it was accepted automatically), and a player is told
 * when the GM answers their plan. Notifications only; nothing here changes anything.
 */
function announceProposals(actor: FoundryActor, changed: unknown, userId: string): void {
  if (userId === game.user.id) return;
  const sender = game.users.get(userId)?.name ?? localize("PF2EAM.Calendar.aPlayer");
  for (const change of proposalChanges(actor, changed)) {
    if (game.user.isGM && change.state === "set") {
      if (change.slot === "calendar") {
        tellGMs(localize("PF2EAM.Alert.planSent", { user: sender, actor: actor.name }));
        continue;
      }
      // An activity request may be accepted automatically a moment later: say which it was.
      const id = (change.raw as { id?: unknown }).id;
      const activityId = (change.raw as { activityId?: unknown }).activityId;
      const slot = change.slot;
      setTimeout(() => {
        const activity = typeof activityId === "string" ? localize(registry.get(activityId)?.labelKey ?? "PF2EAM.UnknownActivity") : localize("PF2EAM.UnknownActivity");
        const still = (actor.flags[MODULE_ID]?.[PROPOSAL_FLAG_KEYS[slot]] as { id?: unknown } | undefined)?.id;
        if (still === id) {
          tellGMs(localize("PF2EAM.Alert.requestSent", { user: sender, actor: actor.name, activity, tab: localize(`PF2EAM.Tab.${slot}`) }));
        } else if (typeof id === "string" && controller?.snapshot().load.state.processedProposals.includes(id)) {
          tellGMs(localize("PF2EAM.Alert.autoAccepted", { user: sender, actor: actor.name, activity }));
        }
      }, 1500);
    } else if (!game.user.isGM && change.state === "cleared" && change.slot === "calendar" && actor.isOwner) {
      ui.notifications.info(localize("PF2EAM.Alert.planAnswered", { actor: actor.name }));
    }
  }
}

/**
 * Tells the GMs something is waiting: a notification on this client and, from the one active GM
 * only (so it is posted once), a chat card whispered to the GMs, which stays in the log.
 */
function tellGMs(text: string): void {
  ui.notifications.info(text);
  if (game.user.isActiveGM) postGmNotice(localize("PF2EAM.Title"), text).catch((error: unknown) => logError("Could not post the notice to chat.", error));
}

/** What players have sent that still waits for the GM: activity requests and downtime plans, over all parties. */
function waitingCount(active: ActivityController): number {
  const { rosters, proposals } = active.snapshot();
  const plans = new Set(rosters.flatMap((roster) => active.planProposals(roster.key).map((p) => p.actorUuid)));
  return new Set(proposals.map((p) => `${p.actorUuid}|${p.slot}`)).size + plans.size;
}

function open(options?: { rosterKey?: string; tab?: string }): Promise<void> {
  if (!controller || !game.ready) {
    ui.notifications.warn(localize("PF2EAM.Gate.notReady"));
    return Promise.resolve();
  }
  return ManagerApp.open(controller, options).then(() => undefined);
}

Hooks.once("init", () => {
  const report = evaluateEnvironment(readEnvironment());
  environment.supported = report.supported;
  const systemId = game.system.id;
  if (!report.supported || !isSupportedSystem(systemId)) {
    // Do nothing at all on an unsupported system or core generation; explain why once the UI is up.
    Hooks.once("ready", () => {
      if (!game.user.isGM) return;
      for (const problem of report.problems) notify("error", problem.key, problem.data);
    });
    return;
  }

  // Money is shown, entered and paid in this system's currency: coins in PF2e, credits in SF2e.
  setCurrency(currencyOf(systemId));
  registerSettings(() => onChange(), playWorkSoundCue);
  // Only this world's system: pf2e and sf2e activities are never registered side by side.
  for (const definition of builtinActivities(systemId)) registry.register(definition);
  // Each system's own rules. PF2e: exploration and downtime planners. SF2e: only what was audited
  // against SF2e's own documents (Earn Income, with its credits table); everything else is track-only.
  if (systemId === "pf2e") for (const planner of [...EXPLORATION_PLANNERS, ...DOWNTIME_PLANNERS]) planners.register(planner);
  else for (const planner of SF2E_PLANNERS) planners.register(planner);
  // Custom projects are house rules, paid and rewarded in the world's own currency (coins or credits).
  planners.register(customProject);
  registry.register(customProjectActivity());
  registerSecretQueries();

  controller = new ActivityController({
    store: new WorldStateStore(stateIO),
    notes: new PrivateNotesStore(privateNotesIO),
    registry,
    user: () => ({ id: game.user.id, isGM: game.user.isGM, isActiveGM: game.user.isActiveGM }),
    worldTime,
    newId,
    rosters: (load) => snapshotRosters(load.state.rosters),
    proposals: (actorUuids) => readProposals(actorUuids, attestations),
    writeProposal,
    clearProposal,
    userOwnsActor,
    autoAccept: autoAcceptTrackOnly,
    planners,
    readings,
    checks,
    resources: { value: resourceValue, spend: spendResource },
    dice,
    // Calendaria's cinematic time skip and dawn, when it is active (src/adapters/time-skip.ts).
    clock: { advance: advanceWorldTime, nextDawn: secondsToNextDawn },
    sounds: { cue: cueWorkSounds },
    checkTiming: calendarCheckTiming,
    executor,
    secrets,
    companions: detectCompanions,
    cards: { post: postResultCard },
    activityLabel: (activityId) => {
      if (activityId === "calendar") return localize("PF2EAM.Calendar.title");
      if (activityId === "living") return localize("PF2EAM.Living.title");
      if (activityId.startsWith("living:")) return localize(`PF2EAM.Living.standard.${activityId.slice("living:".length)}`);
      return localize(registry.get(activityId)?.labelKey ?? activityId);
    },
    logError,
    systemId: () => game.system.id,
    events: { settings: () => ({ tableUuid: eventsTable(), every: eventsEvery() }), draw: drawDowntimeEvent },
    calendarProposals: {
      read: (actorUuids) => readCalendarProposals(actorUuids, attestations),
      write: writeCalendarProposal,
      clear: clearCalendarProposal,
    },
  });

  const created = createApi({
    controller,
    open,
    viewer: () => ({ userId: game.user.id, isGM: game.user.isGM }),
    policy: playerVisibility,
  });
  emitStatus = created.emitStatus;
  const module = game.modules.get(MODULE_ID);
  if (module) module.api = created.api;

  registerSceneControl(() => void open());
  registerPartySheetButton((rosterKey) => void open({ rosterKey }));
  void foundry.applications.handlebars.loadTemplates(Object.values(TEMPLATES));

  if (report.warnings.length > 0) {
    Hooks.once("ready", () => {
      for (const warning of report.warnings) {
        const message = localize(warning.key, warning.data);
        console.warn(`${MODULE_ID} | ${message}`);
        if (game.user.isGM) ui.notifications.warn(message);
      }
    });
  }
});

Hooks.once("setup", () => {
  if (!environment.supported) return;
  // Trusted module code may register its own activities here, before the registry locks.
  Hooks.callAll(`${MODULE_ID}.registerActivities`, game.modules.get(MODULE_ID)?.api);
});

Hooks.once("ready", () => {
  if (!environment.supported || !controller) return;
  registry.lock();
  const active = controller;

  const process = foundry.utils.debounce(() => {
    active.processPending().catch((error: unknown) => {
      logError("Could not process pending proposals.", error);
    });
  }, 250);

  onChange = foundry.utils.debounce(() => {
    ManagerApp.refresh();
    CalendarApp.refresh();
    emitStatus();
  }, 100);

  // Rolls answering a calendar check (from a player's check request, or a reroll of its card) are
  // recorded by the single active GM.
  Hooks.on("createChatMessage", (message: unknown) => {
    const reading = readCheckMessage(message);
    if (!reading) return;
    active.notePlanRoll(reading).catch((error: unknown) => logError("Ignored a roll for a calendar check.", error));
  });

  Hooks.on("updateActor", (actor: FoundryActor, changed: unknown, _options: unknown, userId: string) => {
    // `userId` is stamped by the server from the writer's session; see adapters/authority.ts.
    attestations.observe(actor, changed, userId);
    onChange();
    process();
    announceProposals(actor, changed, userId);
  });
  Hooks.on("createActor", () => onChange());
  Hooks.on("deleteActor", () => onChange());
  // Any clock change, from any source, marks work started or due. Only the active GM writes.
  const sync = foundry.utils.debounce(() => {
    active
      .syncClock()
      .then(({ rewoundBy }) => {
        if (rewoundBy > 0 && game.user.isGM) notify("warn", "PF2EAM.Clock.rewound");
      })
      .catch((error: unknown) => logError("Could not bring activities up to date with the clock.", error));
  }, 250);
  Hooks.on("updateWorldTime", () => {
    onChange();
    sync();
  });

  // A GM on a new browser picks up secret records the other connected GMs hold.
  if (game.user.isGM) void secrets.syncFromOtherGMs().catch((error: unknown) => logError("Could not sync secret records.", error));

  process();
  sync();
  // A GM who was away when requests came in is told on arriving (after automatic acceptance has run).
  if (game.user.isGM) {
    setTimeout(() => {
      const count = waitingCount(active);
      if (count > 0) ui.notifications.info(localize("PF2EAM.Alert.waitingAtLogin", { count }), { permanent: true });
    }, 2000);
  }
  log(`ready (state schema v${active.snapshot().load.state.schemaVersion}, ${registry.all().length} activities)`);
});
