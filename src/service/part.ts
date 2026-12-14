// A part of `agent-browser service` that adds ops to the control door (contract C12, "The ops of stage 1a"): each stage
// adds its part to the service's table (stage 1c: the lists, the scopes, the prompts and the sign-ins, stage1c.ts),
// and stage 1a's handler (service.ts) gives each part its ops and the daemon's own requests.

import type { Answer, DaemonPeer, Req } from "./control.ts";

export interface ServicePart {
  /** The ops that this part adds, each with its work; an op can answer later (a promise). `from`: Handler.handle's. */
  readonly ops: Readonly<Record<string, (req: Req, from?: DaemonPeer) => Answer | Promise<Answer>>>;
  /** The control door's event stream, at the open. */
  attach?(emit: (ev: Record<string, unknown>) => void): void;
  /** After stage 1a applied `config`, with agentwatch's browser.* keys (stage 1b part 1's Chrome unit). */
  onConfig?(keys: Record<string, unknown>): void;
  /** After stage 1a applied `set_sessions` (a complete snapshot). */
  setSessions?(req: Req): void;
  /** After stage 1a applied `session_ended`. */
  sessionEnded?(scope: string): void;
  /**
   * On the Mac, in place of sessionEnded: the `session_ended` of a name whose folders are a live case twin's (APFS
   * ignores case; service.ts). The part records the end only, and removes and closes nothing (board ab-v16.94.26).
   */
  nameEnded?(scope: string): void;
  /** The part's keys of `status`'s data (they replace stage 1a's keys of the same name). */
  status?(): Record<string, unknown>;
  /** The items of `status`'s `sessions` with the part's keys (board ab-4wh.3: `blanket` and `blanket_state`), after every part's status. */
  statusSessions?(rows: Record<string, unknown>[]): Record<string, unknown>[];
  /** Sentences that the part adds to the state's texts: `agent` to the agent's text (I2: none names a stop or a start), `operator` to the operator's. */
  notes?(): { agent: string[]; operator: string[] };
  /** The hello's feature names that the part gives now (C12, the hello: the MCP path's `mcp_token` while its port runs). */
  features?(): readonly string[];
  /**
   * A field rule of the part's feature, after the door's checks and before any part takes the request (C12, the field
   * rules: `programs` and the prefix `prog.`): true makes the whole request a bad request, and the old snapshot stays.
   */
  badRequest?(req: Req): boolean;
  /** A scope that is no session's and that `endpoint` gives a URL (C12, the programs: the scope of an item). */
  endpointScope?(scope: string): boolean;
  /**
   * A daemon's hello came on the control door (C12, the card payments: each waiting `pay_request` goes again); `send`
   * reaches that connection alone (C12, the event failed_closed); `daemon`: its hello's features and the connection's close.
   */
  onHello?(send: (ev: Record<string, unknown>) => void, daemon: DaemonPeer): void;
  /** The service stops. */
  stop?(): void;
}
