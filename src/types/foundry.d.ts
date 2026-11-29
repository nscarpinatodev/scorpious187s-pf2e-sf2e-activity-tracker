/**
 * Minimal ambient declarations for the parts of the Foundry VTT v14 client API this module uses.
 *
 * Hand-written from the installed Foundry 14.371 source (resources/app/client and common), not
 * from a third-party types package. Only members actually used are declared; each was checked
 * against that source. See docs/API-AUDIT.md.
 */

interface FoundryCollection<T> extends Iterable<T> {
  get(id: string): T | undefined;
  find(predicate: (value: T) => boolean): T | undefined;
  filter(predicate: (value: T) => boolean): T[];
  map<U>(transform: (value: T) => U): U[];
  readonly size: number;
  readonly contents: T[];
}

interface FoundryUser {
  readonly id: string;
  readonly name: string;
  readonly isGM: boolean;
  readonly active: boolean;
  /** True when this user is the designated active GM (client/documents/user.mjs). */
  readonly isActiveGM: boolean;
  /** True when the user holds the named permission (common/documents/user.mjs `can`). */
  can(action: string): boolean;
  /** Point-to-point query relayed by the server to this user only (client/documents/user.mjs). */
  query(name: string, data: unknown, options?: { timeout?: number }): Promise<unknown>;
  /** Tokens this user targets (client/documents/user.mjs). */
  readonly targets: Set<unknown>;
}

interface FoundryDocumentStats {
  compendiumSource?: string | null;
  duplicateSource?: string | null;
}

interface FoundryItem {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly _stats?: FoundryDocumentStats;
}

interface FoundryActor {
  readonly id: string;
  readonly uuid: string;
  readonly name: string;
  readonly img: string;
  readonly type: string;
  readonly isOwner: boolean;
  readonly items: FoundryCollection<FoundryItem>;
  readonly flags: Record<string, Record<string, unknown> | undefined>;
  readonly system: Record<string, unknown>;
  /** PF2e party actors only: resolved member actors. */
  readonly members?: FoundryActor[];
  testUserPermission(user: FoundryUser, permission: string | number): boolean;
  getFlag(scope: string, key: string): unknown;
  setFlag(scope: string, key: string, value: unknown): Promise<unknown>;
  unsetFlag(scope: string, key: string): Promise<unknown>;
}

interface FoundrySettingConfig {
  name?: string;
  hint?: string;
  scope: "world" | "client" | "user";
  config: boolean;
  type: unknown;
  default: unknown;
  choices?: Record<string, string>;
  requiresReload?: boolean;
  onChange?: (value: unknown) => void;
  /** A slider for a Number setting (client/applications/settings/config.mjs). */
  range?: { min: number; max: number; step: number };
  /** Shows a file or folder picker: "folder" for a folder path (client/applications/settings/config.mjs). */
  filePicker?: "audio" | "folder" | "image" | true;
}

interface FoundryTimeComponents {
  year: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

interface FoundryModule {
  readonly id: string;
  readonly active: boolean;
  readonly version: string;
  readonly title?: string;
  /** Conventional slot for a module's public API. Not declared by core; assigned by the module itself. */
  api?: unknown;
}

interface FoundryGame {
  readonly ready: boolean;
  readonly version: string;
  readonly release: { generation: number; build: number; version: string };
  readonly system: { id: string; version: string; title: string };
  readonly user: FoundryUser;
  readonly userId: string;
  readonly users: FoundryCollection<FoundryUser> & { readonly activeGM: FoundryUser | null };
  readonly actors: FoundryCollection<FoundryActor> & { readonly party?: FoundryActor | null };
  readonly modules: FoundryCollection<FoundryModule>;
  /** World items; `fromCompendium` turns a compendium document into creatable source (world-collection.mjs). */
  readonly items: { fromCompendium(document: unknown, options?: { keepId?: boolean }): Record<string, unknown> };
  readonly settings: {
    register(namespace: string, key: string, config: FoundrySettingConfig): void;
    get(namespace: string, key: string): unknown;
    set(namespace: string, key: string, value: unknown): Promise<unknown>;
    /** Registered settings, keyed "namespace.key" (client/helpers/client-settings.mjs). */
    readonly settings: Map<string, unknown>;
  };
  readonly time: {
    readonly worldTime: number;
    readonly components: FoundryTimeComponents;
    readonly calendar: { timeToComponents(time?: number): FoundryTimeComponents };
  };
  /** Present in pf2e and sf2e worlds. Only the members read by src/adapters/pf2e.ts are declared. */
  readonly pf2e?: {
    worldClock?: {
      /** Luxon DateTime of the world's creation (src/module/apps/world-clock/app.ts). */
      readonly worldCreatedOn?: {
        readonly isValid: boolean;
        plus(duration: { seconds: number }): { toFormat(format: string): string };
      };
    };
    settings?: { worldClock?: { playersCanView?: boolean; timeConvention?: number } };
  };
  readonly i18n: {
    localize(key: string): string;
    format(key: string, data?: Record<string, unknown>): string;
    has(key: string): boolean;
  };
}

interface FoundryNotifications {
  info(message: string, options?: { localize?: boolean; permanent?: boolean }): unknown;
  warn(message: string, options?: { localize?: boolean; permanent?: boolean }): unknown;
  error(message: string, options?: { localize?: boolean; permanent?: boolean }): unknown;
}

interface FoundryApplicationTab {
  id: string;
  group: string;
  active: boolean;
  cssClass: string;
  label?: string;
  icon?: string;
}

interface FoundryTabsConfiguration {
  tabs: { id: string; icon?: string; label?: string; tooltip?: string; cssClass?: string }[];
  initial?: string;
  labelPrefix?: string;
}

interface FoundryHeaderControl {
  icon: string;
  label: string;
  action?: string;
  visible?: boolean | (() => boolean);
  onClick?: (event: Event) => void;
}

interface FoundryV1HeaderButton {
  label: string;
  class: string;
  icon: string;
  onclick: (event: Event) => void;
}

interface FoundrySceneControlTool {
  name: string;
  title: string;
  icon: string;
  order?: number;
  button?: boolean;
  visible?: boolean;
  onChange?: (event: Event, active: boolean) => void;
}

interface FoundrySceneControl {
  name: string;
  tools: Record<string, FoundrySceneControlTool>;
}

declare namespace foundry {
  namespace utils {
    function randomID(length?: number): string;
    function saveDataToFile(data: string, type: string, filename: string): void;
    function debounce<A extends unknown[]>(callback: (...args: A) => unknown, delay: number): (...args: A) => void;
    function isNewerVersion(v1: string | number, v0: string | number): boolean;
    function escapeHTML(value: string): string;
  }

  namespace applications {
    namespace handlebars {
      function loadTemplates(paths: string[]): Promise<unknown>;
      function renderTemplate(path: string, data: object): Promise<string>;
    }

    namespace api {
      /** Invoked with the application instance as `this` (ApplicationV2 #onClickAction). */
      type ApplicationClickAction = (this: never, event: PointerEvent, target: HTMLElement) => unknown;

      interface ApplicationConfiguration {
        id: string;
        classes: string[];
        tag: string;
        window: { title?: string; icon?: string | false; resizable?: boolean; minimizable?: boolean };
        actions: Record<string, ApplicationClickAction>;
        position: { width?: number | "auto"; height?: number | "auto" };
      }

      interface HandlebarsTemplatePart {
        template: string;
        scrollable?: string[];
        classes?: string[];
        templates?: string[];
      }

      class ApplicationV2 {
        constructor(options?: Partial<ApplicationConfiguration>);
        static DEFAULT_OPTIONS: Partial<ApplicationConfiguration>;
        static TABS: Record<string, FoundryTabsConfiguration>;
        readonly options: ApplicationConfiguration;
        readonly element: HTMLElement;
        readonly rendered: boolean;
        tabGroups: Record<string, string | null>;
        render(options?: boolean | { force?: boolean; parts?: string[] }): Promise<this>;
        close(options?: object): Promise<this>;
        bringToFront(): void;
        changeTab(tab: string, group: string, options?: object): void;
        protected _prepareContext(options: object): Promise<object>;
        protected _prepareTabs(group: string): Record<string, FoundryApplicationTab>;
        protected _getTabsConfig(group: string): FoundryTabsConfiguration | null;
        protected _onRender(context: object, options: object): Promise<void>;
        protected _onClose(options: object): void;
      }

      class HandlebarsApplication extends ApplicationV2 {
        static PARTS: Record<string, HandlebarsTemplatePart>;
        protected _configureRenderParts(options: object): Record<string, HandlebarsTemplatePart>;
        protected _preparePartContext(partId: string, context: object, options: object): Promise<object>;
      }

      function HandlebarsApplicationMixin(base: typeof ApplicationV2): typeof HandlebarsApplication;

      interface DialogButton {
        action?: string;
        label?: string;
        icon?: string;
        default?: boolean;
        callback?: (event: Event, button: HTMLButtonElement, dialog: unknown) => unknown;
      }

      interface DialogConfig {
        window?: { title?: string; icon?: string };
        content?: string;
        modal?: boolean;
        rejectClose?: boolean;
        position?: { width?: number };
        ok?: DialogButton;
        yes?: DialogButton;
        no?: DialogButton;
        /** Called on each render; prompt() passes it through to wait() (client/applications/api/dialog.mjs). */
        render?: (event: unknown, dialog: { close(): Promise<unknown>; element: HTMLElement }) => void;
      }

      class DialogV2 {
        /** Resolves true/false, or null when dismissed. */
        static confirm(config?: DialogConfig): Promise<boolean | null>;
        /** Resolves to the form data object, or null when dismissed. */
        static input(config?: DialogConfig): Promise<Record<string, unknown> | null>;
        /** Resolves to the ok button callback's return value, or null when dismissed. */
        static prompt(config?: DialogConfig): Promise<unknown>;
        /** Resolves to the pressed button's action, or null when dismissed (client/applications/api/dialog.mjs). */
        static wait(
          config?: DialogConfig & {
            buttons?: {
              action: string;
              label: string;
              default?: boolean;
              /** "submit" (the default) validates the form first; "button" does not. */
              type?: string;
              callback?: (event: Event, button: HTMLButtonElement & { form: HTMLFormElement }, dialog: unknown) => unknown;
            }[];
            render?: (event: unknown, dialog: { close(): Promise<unknown> }) => void;
          },
        ): Promise<unknown>;
      }
    }
  }
}

declare const game: FoundryGame;
declare const ui: { notifications: FoundryNotifications; controls?: { render(options?: object): unknown } };
/** Only the members this module uses. `queries` holds handlers keyed by prefixed name (client/config.mjs). */
declare const CONFIG: { queries: Record<string, unknown> };
/** The canvas; null before it is ready. Only the token layer is read (client/canvas/layers/tokens.mjs). */
declare const canvas: { tokens?: unknown } | null;
declare const CONST: {
  DOCUMENT_OWNERSHIP_LEVELS: { NONE: number; LIMITED: number; OBSERVER: number; OWNER: number };
};
declare const Hooks: {
  on(hook: string, callback: (...args: never[]) => unknown): number;
  once(hook: string, callback: (...args: never[]) => unknown): number;
  off(hook: string, id: number): void;
  callAll(hook: string, ...args: unknown[]): boolean;
};
declare function fromUuidSync(uuid: string, options?: { strict?: boolean }): unknown;
/** Resolves any UUID, including compendium documents (client/utils/helpers.mjs). */
declare function fromUuid(uuid: string): Promise<unknown>;
declare function getDocumentClass(documentName: string): {
  create(data: Record<string, unknown>): Promise<{ id: string; name: string } | undefined>;
};
