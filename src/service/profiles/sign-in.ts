// The stored sign-ins in a repo profile (C11, the repo profiles: the sign-in act; C12, the grant): each profile has a
// sign-in act and a type_secret of its own, on its model and its receiver; the act's move goes into that profile.

import type { WindowLock } from "../fetch/lock.ts";
import type { ReceiverPort } from "../receiver.ts";
import { SignInAct, type ActModelPort, type ActReceiver, type ActScreen, type ActStore } from "../signins/act.ts";
import { TypeSecret, type TypeModelPort, type TypeStore } from "../signins/type-secret.ts";

export type ProfileSignInOptions = {
  key: string;
  model: { actPort(): ActModelPort; typePort(): TypeModelPort };
  /** The profile's receiver: C4's act ops, and the import of the act's move. */
  receiver: ActReceiver & { port: ReceiverPort };
  store: ActStore & TypeStore;
  /** Stage 1c's import path (stage1c.ts, moveSignIn). */
  lists: { moveSignIn(payload: unknown, to?: ReceiverPort, imported?: (domain: string, cookiesSet: number) => void): Promise<boolean> };
  /** The record of the profile's sent sign-ins (C12, a profile's `cookie_loss`): the domain and the count of each move. */
  imported?: (domain: string, cookiesSet: number) => void;
  screen: ActScreen;
  /** The profile's one private window, shared with its PageFetch. */
  lock: WindowLock;
  /** The key of a scope's profile now, or null. */
  profileOf: (scope: string) => string | null;
  repoOf: (scope: string) => string | null;
  emit: (ev: Record<string, unknown>) => void;
  log: (line: string) => void;
  typeSecret: boolean;
  /** A travel's act (C12, the travel): its check 1 takes a remote admission, and its grant is the travel's repo key. */
  travel?: { grant: (scope: string) => string | null };
  actWindow?: (window: number) => void;
};

export function profileSignIn(o: ProfileSignInOptions): { act: SignInAct; typeSecret: TypeSecret | null } {
  // Only this profile's own key: a scope that another profile holds now gets no grant here.
  const grant = o.travel?.grant ?? ((scope: string) => { const k = o.profileOf(scope); return k === o.key ? k : null; });
  const remote = o.travel ? { remote: true as const } : {};
  const act = new SignInAct({
    model: o.model.actPort(), receiver: { features: () => o.receiver.features(), request: (op, body, ms) => o.receiver.request(op, body, ms) }, store: o.store, screen: o.screen,
    move: { move: (payload) => o.lists.moveSignIn(payload, o.receiver.port, o.imported) },
    emit: o.emit, log: o.log, repoOf: o.repoOf, lock: o.lock, grant, ...remote, ...(o.actWindow ? { actWindow: o.actWindow } : {}),
  });
  return { act, typeSecret: o.typeSecret ? new TypeSecret({ model: o.model.typePort(), store: o.store, log: o.log, grant, ...remote }) : null };
}
