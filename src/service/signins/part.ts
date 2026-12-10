// The stored sign-ins' part of `agent-browser service` (contract C12, "The stored sign-ins"; board ab-v16.97.2, stage 1e
// part 1): the eight ops, the feature `sign_ins` in the hello, the key `sign_ins` of `status`, and the `sign_ins` event
// at each change of the store's state. The store is store.ts; the protections of the service's memory are protect.ts.
// The Mac has the part too from stage 4 (boards ab-v16.97.14 and ab-v16.97.15; C11, the sign-in act): there a reading of
// the protection's background reader that does not hold locks an open store at once, and the `sign_ins` event goes.
//
// The card payments (C12, "The card payments"; board ab-sta.5): the ops `card_seal` and `pay_approve`, the events
// `pay_request`, `pay_result` and `pay`, and the feature `card_pay` in the hello come only with the option `cardPay`.
// It is off by default: only the service's `--card-pay` gives it (service.ts, board ab-sta.7; agentwatch does not pass
// it yet), and the fake never does (C12), so both ops answer `unsupported` and no event of the payment goes.

import { forFeature, SIGN_IN_OPS, SIGN_INS_AGENT_OPS, SIGN_INS_USERNAME_OPS, type Answer, type By, type Req } from "../control.ts";
import type { ServicePart } from "../part.ts";
import { PayRequests, type PayRequestsOptions } from "../pay/request.ts";
import { TRAVEL_PAY_FEATURE } from "../pay/wire.ts";
import { SignInStore, type SignInStoreOptions, type StoreState } from "./store.ts";

/** The ops of stage 1e part 1 (C12, "The ops of stage 1a": the stored sign-ins come with stage 1e part 1). */
export const STAGE_1E1_OPS = SIGN_IN_OPS;
/** The feature name of the stored sign-ins (C12, the hello). */
export const SIGN_INS_FEATURE = "sign_ins";
/** The feature name of the list's paths (C12, the stored sign-ins): AgentBrowser.signIns gives each path, send_to and mark. */
export const SIGN_INS_PATHS_FEATURE = "sign_ins_paths";
/** The feature name of the agent's edits (C12, the stored sign-ins): sign_in_fix and sign_in_agent_seal, with `sign_ins`. */
export const SIGN_INS_AGENT_FEATURE = "sign_ins_agent";
/** The feature name of the username fix (C12, the stored sign-ins): its three ops, with `sign_ins`. */
export const SIGN_INS_USERNAME_FEATURE = "sign_ins_username";
/** The feature name of type_secret's mark (C12, the stored sign-ins: the record's `agent_typing`), with `sign_ins`. */
export const TYPE_SECRET_FEATURE = "type_secret";
/** The feature name of the card payments (C12, the card payments): only a part with the option `cardPay` gives it. */
export const CARD_PAY_FEATURE = "card_pay";
/**
 * The feature name of the card payment through the travel (C12): the serving Mac with the payment act lists it, never
 * `card_pay`; its ops `card_seal` and `pay_approve` are unsupported, and its `pay` event goes only to a daemon that lists it.
 */
export { TRAVEL_PAY_FEATURE };
/** The ops of the card payments (C12): only with the feature `card_pay`. */
export const CARD_PAY_OPS = ["card_seal", "pay_approve"] as const;
/** The card payments' option (off by default; `--card-pay` or a test): PayRequests' facts and the preparation and the act. */
export type CardPayOptions = Omit<PayRequestsOptions, "store" | "stateFolder" | "log" | "emit">;

export class SignInsPart implements ServicePart {
  readonly store: SignInStore;
  /** The card payments' requests, only with the option `cardPay` (the feature `card_pay`). */
  readonly pay: PayRequests | null;
  readonly ops: Readonly<Record<string, (req: Req) => Answer | Promise<Answer>>>;
  private emit: (ev: Record<string, unknown>) => void = () => {};
  /** The state of the last `sign_ins` event: the store starts in `none` (C12: an event at each change). */
  private told: StoreState = "none";

  /** type_secret's mark (C12): on Linux only until the Mac has a check of C11's rule 8. */
  private readonly typeSecret: boolean;

  /** The serving Mac with the payment act (C11, the card payment through the travel): the feature `travel_pay`, and no card side. */
  private readonly travelPay: () => boolean;

  constructor(o: SignInStoreOptions & { cardPay?: CardPayOptions; typeSecret?: boolean; travelPay?: () => boolean }) {
    const { cardPay, typeSecret, travelPay, ...storeOptions } = o;
    this.travelPay = travelPay ?? (() => false);
    this.typeSecret = typeSecret ?? process.platform === "linux";
    this.store = new SignInStore(storeOptions);
    // The Mac (C12, the protections): a reading that does not hold locks an open store, with its event.
    storeOptions.watchProtections?.(() => { if (this.store.lockUnprotected()) this.tell(); });
    const op = (req: Req): Answer | Promise<Answer> => {
      const a = this.store.handle(req);
      if (!(a instanceof Promise)) { this.tell(); return a; }
      // An op that answers later: its event goes out after its answer, as the door sends the events of an op that answers at once.
      return a.finally(() => setImmediate(() => this.tell()));
    };
    const ops: Record<string, (req: Req) => Answer | Promise<Answer>> = Object.fromEntries([...STAGE_1E1_OPS, ...SIGN_INS_AGENT_OPS, ...SIGN_INS_USERNAME_OPS].map((name) => [name, op]));
    this.pay = cardPay ? new PayRequests({ ...cardPay, store: this.store, stateFolder: o.stateFolder, log: o.log, emit: (ev) => this.emit(ev) }) : null;
    if (this.pay) {
      const pay = this.pay;
      ops.card_seal = op;
      ops.pay_approve = (req) => pay.approve(req.request as string, req.sealed as { text: string; sender: string; rid: string; at: string }, (req.by as By).kind);
    }
    this.ops = ops;
  }

  private tell(): void {
    const state = this.store.state();
    if (state === this.told) return;
    this.told = state;
    this.emit({ t: "ev", ev: "sign_ins", state, pane_key: this.store.paneKey() });
  }

  attach(emit: (ev: Record<string, unknown>) => void): void { this.emit = emit; }
  /** The sign-in act's `sign_in` events (C12), on the control door's stream. */
  emitEvent(ev: Record<string, unknown>): void { this.emit(ev); }
  /** The serving Mac's `pay` event (C12): only a daemon whose hello lists `travel_pay` gets it. */
  emitTravelPay(ev: Record<string, unknown>): void { this.emit(forFeature(ev, TRAVEL_PAY_FEATURE)); }
  features(): readonly string[] { return [SIGN_INS_FEATURE, SIGN_INS_PATHS_FEATURE, SIGN_INS_AGENT_FEATURE, SIGN_INS_USERNAME_FEATURE, ...(this.typeSecret ? [TYPE_SECRET_FEATURE] : []), ...(this.pay ? [CARD_PAY_FEATURE] : []), ...(this.travelPay() ? [TRAVEL_PAY_FEATURE] : [])]; }
  status(): Record<string, unknown> { return { sign_ins: this.store.status() }; }
  /** C12: each `pay_request` that still waits goes again after each new hello of the daemon. */
  onHello(): void { this.pay?.resend(); }
  stop(): void { this.pay?.stop(); this.store.stop(); }
}
