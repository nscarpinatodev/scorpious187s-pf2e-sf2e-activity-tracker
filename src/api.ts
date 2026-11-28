import type { ActivityController, Snapshot } from "./app/controller.ts";
import { API_VERSION } from "./constants.ts";
import { isOccupying } from "./domain/transitions.ts";
import type { ActivityDefinition, ActivityDescriptor, ActivityMode, AssignmentStatus } from "./domain/types.ts";
import { visibleMembers, visibleRosters, type PlayerVisibility, type Viewer } from "./domain/visibility.ts";

/**
 * Public extension API, exposed as `game.modules.get("pf2e-activity-manager").api`.
 * Documented in docs/EXTENSION-API.md. Nothing here grants a caller more than the current user
 * already has: reads are filtered to what that user can see, and requests go through the same
 * validated paths as the interface.
 */

export interface PublicAssignment {
  rosterKey: string;
  actorUuid: string;
  activityId: string;
  mode: ActivityMode;
  status: AssignmentStatus;
}

export interface PublicStatus {
  /** Revision of the module's world state. */
  revision: number;
  /** Current assignments the user can see. */
  assignments: PublicAssignment[];
}

export interface ActivityManagerApi {
  readonly version: number;
  /** Opens the manager window. */
  open(options?: { rosterKey?: string; tab?: string }): Promise<void>;
  /** Describes every registered activity. Plain data; contains no functions. */
  getActivities(): ActivityDescriptor[];
  /**
   * Asks for an activity on an actor the current user owns. Creates a proposal for GM review;
   * it changes nothing by itself. Resolves to the proposal ID.
   */
  submitProposal(request: { rosterKey: string; actorUuid: string; activityId: string }): Promise<string>;
  /**
   * Registers an activity definition. For trusted module code only, and only during startup
   * (before the `ready` hook). Throws when the definition is invalid or the window has passed.
   */
  registerActivity(definition: Omit<ActivityDefinition, "origin">): void;
  /** Subscribes to sanitized status changes. Returns an unsubscribe function. */
  onStatusChange(listener: (status: PublicStatus) => void): () => void;
}

/** What a given user may know about current assignments. Pure. */
export function buildPublicStatus(snapshot: Snapshot, viewer: Viewer, policy: PlayerVisibility): PublicStatus {
  const assignments: PublicAssignment[] = [];
  for (const roster of visibleRosters(viewer, snapshot.rosters)) {
    const visible = new Set(visibleMembers(viewer, roster, policy).map((member) => member.uuid));
    for (const assignment of Object.values(snapshot.load.state.rosterStates[roster.key]?.assignments ?? {})) {
      if (!isOccupying(assignment.status) || !visible.has(assignment.actorUuid)) continue;
      assignments.push({
        rosterKey: roster.key,
        actorUuid: assignment.actorUuid,
        activityId: assignment.activityId,
        mode: assignment.mode,
        status: assignment.status,
      });
    }
  }
  return { revision: snapshot.load.state.revision, assignments };
}

export interface ApiPorts {
  controller: ActivityController;
  open: (options?: { rosterKey?: string; tab?: string }) => Promise<void>;
  viewer: () => Viewer;
  policy: () => PlayerVisibility;
}

export function createApi(ports: ApiPorts): { api: ActivityManagerApi; emitStatus: () => void } {
  const listeners = new Set<(status: PublicStatus) => void>();

  const api: ActivityManagerApi = {
    version: API_VERSION,
    open: (options) => ports.open(options),
    getActivities: () => ports.controller.registry.descriptors(),
    submitProposal: (request) => {
      if (typeof request !== "object" || request === null) return Promise.reject(new TypeError("Invalid proposal request."));
      return ports.controller.propose(String(request.rosterKey), String(request.actorUuid), String(request.activityId));
    },
    registerActivity: (definition) => {
      ports.controller.registry.register({ ...definition, origin: "external" });
    },
    onStatusChange: (listener) => {
      if (typeof listener !== "function") throw new TypeError("Listener must be a function.");
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const emitStatus = (): void => {
    if (listeners.size === 0) return;
    const status = buildPublicStatus(ports.controller.snapshot(), ports.viewer(), ports.policy());
    for (const listener of listeners) {
      try {
        listener(structuredClone(status));
      } catch (error) {
        console.error(error);
      }
    }
  };

  return { api: Object.freeze(api), emitStatus };
}
