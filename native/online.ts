import { clipboard, type JsonValue } from "starhermit:engine";
import { connectGame, matchmaking, player, requestSignIn, rooms, sessions,
  type GameSocket, type MatchTicket, type Room, type RoomSocket } from "starhermit:platform";
import { storage } from "starhermit:storage";
import * as ui from "starhermit:ui";
import { Content, type Actor, type CityMap, type Cmd, type Ev, type State } from "./classic.ts";
import { tr } from "./i18n.ts";
import { localizedStyle as __l10nStyle } from "./l10n/font.ts";

export interface OnlineSeat { id: string; actor: Actor; name: string }
export interface OnlineView {
  type: "city-table";
  mode: "friends" | "open";
  state: State;
  seats: OnlineSeat[];
  revision: number;
  deadline: number;
  events: Ev[];
}

let onView: (view: OnlineView, sessionId: string) => void = () => {};
let onError: (text: string) => void = () => {};
let lobbyOpen = false;
let lobbyVersion = 0;
let room: Room | null = null;
let roomSocket: RoomSocket | null = null;
let table: GameSocket | null = null;
let tableId = "";
let view: OnlineView | null = null;
let pending = false;
let ticket: MatchTicket | null = null;
let pollTimer: number | null = null;
let busy = false;
let lobbyMessage = "";
let recentId = "";
let code = "";
let map: CityMap = "city";
let sharedAlbum = false;

export function initOnline(receive: typeof onView, error: typeof onError): void {
  onView = receive;
  onError = error;
}

function onlineStorageKey(): string { return `online-table.${player()?.userId ?? "guest"}`; }

function friendlyError(error: unknown): string {
  const details = error as { code?: string; message?: string } | null;
  if (details?.code === "server_starting") return tr("The city is opening. Try again in a moment.");
  return details?.message || tr("Could not connect to the table.");
}

function stopPoll(): void {
  if (pollTimer !== null) clearTimeout(pollTimer);
  pollTimer = null;
}

function closeRoomLink(): void {
  roomSocket?.close();
  roomSocket = null;
}

export function leaveOnlineBoard(): void {
  table?.close();
  table = null;
  tableId = "";
  view = null;
  pending = false;
  closeRoomLink();
}

export function onlineViewer(current: OnlineView): Actor | null {
  const user = player()?.userId;
  return current.seats.find(seat => seat.id === user)?.actor ?? null;
}

export function onlineWaiting(): boolean { return pending || table?.state !== "open"; }

export function sendOnlineCommand(command: Cmd): boolean {
  if (!view || !table || onlineWaiting()) return false;
  const sent = table.sendCommand({ type: "city-command", revision: view.revision, command: command as unknown as JsonValue });
  if (sent) pending = true;
  return sent;
}

export function connectOnline(sessionId: string): void {
  if (!sessionId || !player() || (table && tableId === sessionId && table.state !== "closed")) return;
  table?.close();
  view = null;
  pending = false;
  tableId = sessionId;
  ticket = null;
  stopPoll();
  const link = connectGame(sessionId);
  table = link;
  link.on("open", () => {
    if (table === link) link.sendCommand({ type: "city-sync" });
  });
  link.on("game", data => {
    if (table !== link) return;
    const next = data as unknown as OnlineView;
    if (next?.type !== "city-table" || !onlineViewer(next) || (view && next.revision < view.revision)) return;
    pending = false;
    const same = view?.revision === next.revision;
    view = same ? { ...next, events: [] } : next;
    recentId = sessionId;
    try { storage.setJson(onlineStorageKey(), sessionId); } catch { /* the match is still playable */ }
    lobbyOpen = false;
    onView(view, sessionId);
  });
  link.on("error", message => {
    if (table !== link) return;
    pending = false;
    if (view) onError(message);
    else lobbyMessage = tr("Could not connect to the table.");
  });
  link.on("stopped", reason => {
    if (table !== link) return;
    pending = false;
    if (reason !== "ended" || !view?.state.terminal) onError(tr("The table connection closed. Rejoin it from Online table."));
  });
}

function adoptRoom(next: Room, joinOnStart: boolean): void {
  room = next;
  if (next.gameSessionId) {
    if (joinOnStart && lobbyOpen) connectOnline(next.gameSessionId);
    return;
  }
  if (roomSocket) return;
  const socket = rooms.connect(next.id);
  roomSocket = socket;
  socket.on("roster", updated => {
    if (socket === roomSocket) adoptRoom(updated, joinOnStart);
  });
}

export function openOnlineLobby(): void {
  lobbyOpen = true;
  lobbyMessage = "";
  const version = ++lobbyVersion;
  if (!player()) return;
  recentId = "";
  try {
    const saved = storage.getJson(onlineStorageKey());
    if (typeof saved === "string") recentId = saved;
  } catch { /* storage optional */ }
  if (recentId) {
    const saved = recentId;
    void sessions.get(saved).then(active => {
      if (version === lobbyVersion && recentId === saved && active?.status !== "active") recentId = "";
    }, () => {});
  }
  void rooms.mine().then(current => {
    if (lobbyOpen && version === lobbyVersion && current && (current.metadata as { cityTable?: boolean } | null)?.cityTable) {
      adoptRoom(current, !current.gameSessionId);
    }
  }, () => {});
}

export function closeOnlineLobby(): void {
  lobbyOpen = false;
  lobbyVersion++;
  closeRoomLink();
  room = null;
  stopPoll();
  if (ticket?.status === "queued") void matchmaking.cancel().catch(() => {});
  ticket = null;
}

function run(action: (current: () => boolean) => Promise<void>): void {
  if (busy) return;
  busy = true;
  lobbyMessage = "";
  const version = lobbyVersion;
  const user = player()?.userId;
  const current = () => lobbyOpen && version === lobbyVersion && player()?.userId === user;
  void action(current).catch(error => {
    if (current()) lobbyMessage = friendlyError(error);
  }).finally(() => { busy = false; });
}

function checkTicket(next: MatchTicket | null): void {
  if (!lobbyOpen) return;
  if (next?.status === "matched" && next.sessionId) { connectOnline(next.sessionId); return; }
  ticket = next;
  if (next?.status !== "queued") { stopPoll(); return; }
  const version = lobbyVersion;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    void matchmaking.ticket().then(value => {
      if (version === lobbyVersion) checkTicket(value);
    }, error => {
      if (version === lobbyVersion) { ticket = null; lobbyMessage = friendlyError(error); }
    });
  }, 1400);
}

function actionButton(id: string, title: string, width: number, disabled = false, primary = false): boolean {
  return ui.id(id).style(__l10nStyle("btn"), __l10nStyle(primary && "btn-primary"), __l10nStyle({ width }))
    .button(title, { disabled });
}

function drawRoom(current: Room, width: number): void {
  const humans = current.participants.filter(seat => !seat.isAi);
  ui.paragraph(tr("Friend table · {n} players", { n: humans.length }), width);
  for (const seat of humans) ui.label(seat.displayName || seat.username);
  if (current.gameSessionId) {
    if (actionButton("online-resume-room", tr("Resume online table"), width, busy, true)) connectOnline(current.gameSessionId);
  } else {
    if (current.joinCode && actionButton("online-copy", tr("Copy room code {code}", { code: current.joinCode }), width)) {
      try { clipboard.writeText(current.joinCode); lobbyMessage = tr("Room code copied."); }
      catch { lobbyMessage = current.joinCode; }
    }
    if (current.hostUserId === player()?.userId) {
      if (actionButton("online-start", tr("Start friend match"), width, busy || humans.length < 2, true)) {
        run(async (active) => {
          const started = await rooms.start(current.id);
          if (active()) adoptRoom(started, true);
        });
      }
    } else {
      ui.paragraph(tr("Waiting for your host to start."), width);
    }
  }
  if (actionButton("online-leave-room", tr("Leave friend table"), width, busy)) {
    run(async (active) => {
      await rooms.leave(current.id);
      if (active()) {
        closeRoomLink();
        room = null;
      }
    });
  }
}

export function drawOnlineLobby(width: number, onBack: () => void): void {
  const user = player();
  ui.column("city-online", () => {
    ui.style(__l10nStyle("h2")).label(tr("Online table"));
    if (!user) {
      ui.paragraph(tr("Sign in to sit at a City Fortune table."), width);
      if (actionButton("online-sign-in", tr("starhermit.signIn"), width, busy, true)) {
        run(async () => {
          const version = lobbyVersion;
          if (await requestSignIn() && lobbyOpen && version === lobbyVersion) openOnlineLobby();
        });
      }
    } else if (room) {
      drawRoom(room, width);
    } else if (ticket?.status === "queued") {
      ui.paragraph(tr("Looking for another player…"), width);
      if (actionButton("online-cancel-search", tr("Cancel search"), width, busy)) {
        run(async (active) => {
          await matchmaking.cancel();
          if (active()) { stopPoll(); ticket = null; }
        });
      }
    } else {
      if (recentId && actionButton("online-resume", tr("Resume online table"), width, busy)) connectOnline(recentId);
      if (actionButton("online-open", tr("Find an open table"), width, busy, true)) {
        run(async (active) => {
          const next = await matchmaking.enqueue([]);
          if (active()) checkTicket(next);
          else if (next.status === "queued" && player()?.userId === user.userId) await matchmaking.cancel();
        });
      }
      const choice = Content.MAPS.findIndex(item => item.id === map);
      const index = ui.id("online-map").select(tr("City map"), choice, Content.MAPS.map(item => tr(item.name)));
      map = Content.MAPS[index]?.id ?? "city";
      sharedAlbum = ui.id("online-shared").checkbox(tr("Share one album"), sharedAlbum);
      if (actionButton("online-host", tr("Host a friend table"), width, busy)) {
        run(async (active) => {
          const created = await rooms.create({ teamCount: 1, seatsPerTeam: sharedAlbum ? 2 : 4,
            isVisible: false, joinInProgress: false, backfillAiPlayers: false,
            metadata: { cityTable: true, map, sharedAlbum } });
          if (!active()) return;
          const opened = created.status === "lobby" ? await rooms.open(created.id) : created;
          if (active()) adoptRoom(opened, true);
        });
      }
      code = ui.textField("online-room-code", code, { width: Math.min(width, 250), maxChars: 24, placeholder: tr("Room code") });
      if ((actionButton("online-join", tr("Join a friend table"), width, busy || !code.trim()) || ui.submitted("online-room-code")) && code.trim()) {
        run(async (active) => {
          const joined = await rooms.joinByCode(code.trim());
          if (active()) adoptRoom(joined, true);
        });
      }
    }
    if (lobbyMessage) ui.paragraph(lobbyMessage, width);
    if (actionButton("online-back", tr("Back"), width)) { closeOnlineLobby(); onBack(); }
  }, { width, spacing: 9, align: "start" });
}
