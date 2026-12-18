import type { Env } from "./types.js";
import type { BattlePlayer, BattleQuestion, BattleRoomState } from "./types.js";
import { isPublicCard } from "./catalog.js";
import { isQuarantinedCategory } from "./content-safety.js";
import { WordDuelRoom, WORD_DUEL_STORAGE_KEY } from "./word-duel-room.js";
import { KnowMeRoom } from "./know-me-room.js";
import { KNOW_ME_STORAGE_KEY } from "./know-me-rules.js";
import { MemberActivityLedger, MEMBER_ACTIVITY_STORAGE_KEY } from "./member-activity-ledger.js";

const QUESTION_TIME_MS = 15_000;
const REVEAL_TIME_MS = 4_000;
const LOBBY_TTL_MS = 30 * 60_000;
const FINISHED_TTL_MS = 5 * 60_000;
const MAX_PLAYERS = 20;
// Families and classrooms often share one Wi-Fi network, so players from one
// network may fill a room up to MAX_PLAYERS. Flood protection stays per
// network elsewhere: the API Worker limits connection attempts per network per
// minute and room creation per network per hour, rooms need their private
// eight-character code, and here one network may hold only one not-yet-joined
// connection at a time.
const MAX_SOCKETS = MAX_PLAYERS;
const MAX_PREJOIN_SOCKETS = 4;
const MAX_PREJOIN_SOCKETS_PER_NETWORK = 1;
const PREJOIN_TTL_MS = 15_000;
const MAX_MESSAGE_BYTES = 8_192;
const MESSAGE_RATE_WINDOW_MS = 10_000;
const MAX_MESSAGES_PER_WINDOW = 30;

const BATTLE_ERROR_CODES: Readonly<Record<string, string>> = Object.freeze({
  "Invalid message": "INVALID_MESSAGE",
  "Room not found": "ROOM_NOT_FOUND",
  "Join the room first": "JOIN_ROOM_FIRST",
  "Battle already started": "BATTLE_ALREADY_STARTED",
  "Room is full": "ROOM_FULL",
  "Invite another player to start": "NEED_ANOTHER_PLAYER",
  "Invalid room code": "INVALID_ROOM_CODE",
  "Player name is required": "PLAYER_NAME_REQUIRED",
  "Too many messages": "MESSAGE_RATE_LIMITED",
});

interface InitPayload {
  code: string;
  category: string;
  difficulty: string;
  hostToken: string;
  questions: BattleQuestion[];
}

interface SocketAttachment {
  playerId?: string;
  connectedAt?: number;
  clientKey?: string;
  messageWindowStartedAt?: number;
  messageCount?: number;
}

function isPublicRoom(room: BattleRoomState): boolean {
  return !isQuarantinedCategory(room.category)
    && Array.isArray(room.questions)
    && room.questions.length > 0
    && room.questions.every((question) => isPublicCard(question.id, room.category));
}

export class BattleRoom implements DurableObject {
  private wordDuel?: WordDuelRoom;
  private knowMe?: KnowMeRoom;
  private dispatchQueue: Promise<unknown> = Promise.resolve();
  constructor(private readonly ctx: DurableObjectState, private readonly env: Partial<Env> = {}) {}

  private duelRoom(): WordDuelRoom {
    return this.wordDuel ||= new WordDuelRoom(this.ctx, this.env);
  }

  private quizRoom(): KnowMeRoom {
    return this.knowMe ||= new KnowMeRoom(this.ctx);
  }

  private dispatch<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.dispatchQueue.then(operation);
    this.dispatchQueue = next.catch(() => undefined);
    return next;
  }

  fetch(request: Request): Promise<Response> {
    // Cross-kind guards and initialization are one serialized operation, so
    // simultaneous internal callers cannot create two games in one object.
    return this.dispatch(() => this.routeFetch(request));
  }

  private async routeFetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/member-activity/")) {
      // Only the API Worker's fixed `member-activity:v1` object holds the
      // sign-up follow-up counts; refuse any object that already holds a game.
      if (await this.ctx.storage.get("room")) return new Response("Room type mismatch", { status: 409 });
      const quiz = await this.ctx.storage.get<{ kind?: string }>(KNOW_ME_STORAGE_KEY);
      if (quiz?.kind === "know-me") return new Response("Room type mismatch", { status: 409 });
      const duel = await this.ctx.storage.get<{ kind?: string }>(WORD_DUEL_STORAGE_KEY);
      if (duel?.kind === "word-duel") return new Response("Room type mismatch", { status: 409 });
      const url = new URL(request.url);
      url.pathname = path.slice("/member-activity".length);
      return new MemberActivityLedger(this.ctx.storage).fetch(new Request(url, request));
    }
    const ledger = await this.ctx.storage.get<{ kind?: string }>(MEMBER_ACTIVITY_STORAGE_KEY);
    if (ledger?.kind === "member-activity") return new Response("Room type mismatch", { status: 409 });
    if (path.startsWith("/know-me/")) {
      if (await this.ctx.storage.get("room")) return new Response("Room type mismatch", { status: 409 });
      const duel = await this.ctx.storage.get<{ kind?: string }>(WORD_DUEL_STORAGE_KEY);
      if (duel?.kind === "word-duel") return new Response("Room type mismatch", { status: 409 });
      const url = new URL(request.url);
      url.pathname = path.slice("/know-me".length);
      return this.quizRoom().fetch(new Request(url, request));
    }
    if (path.startsWith("/word-duel/")) {
      // Public Word Duel routing uses a separate `word-duel:<code>` object name.
      // Fail closed if an internal caller ever points it at a quiz battle object.
      if (await this.ctx.storage.get("room")) return new Response("Room type mismatch", { status: 409 });
      const quiz = await this.ctx.storage.get<{ kind?: string }>(KNOW_ME_STORAGE_KEY);
      if (quiz?.kind === "know-me") return new Response("Room type mismatch", { status: 409 });
      const url = new URL(request.url);
      url.pathname = path.slice("/word-duel".length);
      return this.duelRoom().fetch(new Request(url, request));
    }
    if (path === "/init") {
      const duel = await this.ctx.storage.get<{ kind?: string }>(WORD_DUEL_STORAGE_KEY);
      if (duel?.kind === "word-duel") return new Response("Room type mismatch", { status: 409 });
      const quiz = await this.ctx.storage.get<{ kind?: string }>(KNOW_ME_STORAGE_KEY);
      if (quiz?.kind === "know-me") return new Response("Room type mismatch", { status: 409 });
    }
    if (path === "/init" && request.method === "POST") return this.initialize(request);
    if (path === "/connect" && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const room = await this.ctx.storage.get<BattleRoomState>("room");
      if (!room) {
        this.closeSockets(1008, "Room not found");
        return new Response("Room not found", {
          status: 404,
          headers: { "cache-control": "no-store" },
        });
      }
      if (!isPublicRoom(room)) {
        // Match the unknown-room response so a room code cannot be used to
        // enumerate held or invalid pre-deployment state.
        await this.expireRoom(1008, "Room not found");
        return new Response("Room not found", {
          status: 404,
          headers: { "cache-control": "no-store" },
        });
      }
      const now = Date.now();
      if (
        (room.phase === "lobby" || room.phase === "finished")
        && room.deadline <= now
      ) {
        await this.expireRoom();
        return new Response("Room expired", {
          status: 410,
          headers: { "cache-control": "no-store" },
        });
      }
      if (room.phase !== "lobby") {
        return new Response("Battle already started", {
          status: 409,
          headers: { "cache-control": "no-store" },
        });
      }

      const clientKey = request.headers.get("x-jakh-client-key");
      if (!clientKey || !/^[A-Za-z0-9_-]{43}$/u.test(clientKey)) {
        return new Response("Invalid connection", {
          status: 403,
          headers: { "cache-control": "no-store" },
        });
      }

      this.closeExpiredPreJoinSockets(now);
      const sockets = this.ctx.getWebSockets().filter((socket) => {
        const attachment = this.socketAttachment(socket);
        return Boolean(attachment.playerId)
          || (
            typeof attachment.connectedAt === "number"
            && attachment.connectedAt + PREJOIN_TTL_MS > now
          );
      });
      if (room.players.length >= MAX_PLAYERS || sockets.length >= MAX_SOCKETS) {
        return new Response("Room is full", {
          status: 429,
          headers: { "cache-control": "no-store", "retry-after": "5" },
        });
      }
      const preJoinSockets = sockets.filter((socket) => {
        return !this.socketAttachment(socket).playerId;
      }).length;
      if (preJoinSockets >= MAX_PREJOIN_SOCKETS) {
        return new Response("Too many pending connections", {
          status: 429,
          headers: { "cache-control": "no-store", "retry-after": "5" },
        });
      }
      const networkPreJoinSockets = sockets.filter((socket) => {
        const attachment = this.socketAttachment(socket);
        return !attachment.playerId && attachment.clientKey === clientKey;
      }).length;
      if (networkPreJoinSockets >= MAX_PREJOIN_SOCKETS_PER_NETWORK) {
        return new Response("Too many pending connections from this network", {
          status: 429,
          headers: { "cache-control": "no-store", "retry-after": "5" },
        });
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ connectedAt: now, clientKey } satisfies SocketAttachment);
      await this.scheduleAlarm(room, now);
      const workerVersionId = request.headers.get("x-jakh-worker-version");
      return new Response(null, {
        status: 101,
        headers: workerVersionId ? { "x-jakh-worker-version": workerVersionId } : undefined,
        webSocket: client,
      });
    }
    return new Response("Not found", { status: 404 });
  }

  private async initialize(request: Request): Promise<Response> {
    const existing = await this.ctx.storage.get<BattleRoomState>("room");
    if (existing) {
      if (!isPublicRoom(existing)) await this.expireRoom(1008, "Room not found");
      return new Response("Room already exists", { status: 409 });
    }

    const payload = await request.json() as InitPayload;
    if (
      isQuarantinedCategory(payload.category)
      || !Array.isArray(payload.questions)
      || payload.questions.length === 0
      || payload.questions.some((question) => !isPublicCard(question.id, payload.category))
    ) {
      return new Response("Category is unavailable", {
        status: 503,
        headers: { "cache-control": "no-store" },
      });
    }
    const now = Date.now();
    const room: BattleRoomState = {
      code: payload.code,
      category: payload.category,
      difficulty: payload.difficulty,
      hostToken: payload.hostToken,
      players: [],
      questions: payload.questions,
      currentQ: 0,
      phase: "lobby",
      answers: {},
      questionStartTime: 0,
      deadline: now + LOBBY_TTL_MS,
      createdAt: now,
    };
    await this.save(room);
    return new Response("Created", { status: 201 });
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string" && message.byteLength > MAX_MESSAGE_BYTES) {
      socket.close(1009, "Message too large");
      return;
    }
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    if (typeof message === "string" && new TextEncoder().encode(text).byteLength > MAX_MESSAGE_BYTES) {
      socket.close(1009, "Message too large");
      return;
    }
    if (!this.consumeMessageAllowance(socket)) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      this.rejectSocket(socket, "Invalid message");
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      this.rejectSocket(socket, "Invalid message");
      return;
    }
    const payload = parsed as Record<string, unknown>;

    const room = await this.ctx.storage.get<BattleRoomState>("room");
    if (!room) {
      this.send(socket, { type: "error", code: "ROOM_NOT_FOUND", message: "Room not found" });
      await this.expireRoom(1008, "Room not found");
      return;
    }
    if (!isPublicRoom(room)) {
      await this.expireRoom(1008, "Room not found");
      return;
    }

    if (payload.type === "join-room") {
      await this.join(socket, room, payload);
      return;
    }

    const attachment = this.socketAttachment(socket);
    const player = room.players.find((item) => item.id === attachment.playerId);
    if (!player) {
      this.rejectSocket(socket, "Join the room first");
      return;
    }

    if (payload.type === "start-game") {
      if (room.phase !== "lobby" || !player.isHost) return;
      if (room.players.length < 2) {
        this.send(socket, {
          type: "error",
          code: "NEED_ANOTHER_PLAYER",
          message: "Invite another player to start",
        });
        return;
      }
      await this.startQuestion(room);
      return;
    }

    if (payload.type === "submit-answer") {
      await this.submitAnswer(room, player, payload);
    }
  }

  async webSocketClose(socket: WebSocket): Promise<void> {
    const room = await this.ctx.storage.get<BattleRoomState>("room");
    if (!room) return;
    if (!isPublicRoom(room)) {
      await this.expireRoom(1008, "Room not found");
      return;
    }
    const attachment = this.socketAttachment(socket);
    if (!attachment.playerId) return;

    const departed = room.players.find((player) => player.id === attachment.playerId);
    room.players = room.players.filter((player) => player.id !== attachment.playerId);
    delete room.answers[attachment.playerId];

    if (!room.players.length && room.phase === "lobby") {
      await this.expireRoom();
      return;
    }

    if (room.phase === "lobby" && departed?.isHost && room.players[0]) {
      room.players[0].isHost = true;
      const promoted = this.ctx.getWebSockets().find((candidate) => {
        return this.socketAttachment(candidate).playerId === room.players[0]?.id;
      });
      if (promoted) this.send(promoted, { type: "joined", playerId: room.players[0].id, isHost: true });
    }

    await this.save(room);
    if (room.phase === "question" && Object.keys(room.answers).length >= room.players.length) {
      await this.reveal(room);
      return;
    }
    if (room.phase !== "finished") this.broadcast({ type: "room-update", roomState: this.snapshot(room) });
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    await this.webSocketClose(socket);
  }

  alarm(): Promise<void> {
    return this.dispatch(() => this.routeAlarm());
  }

  private async routeAlarm(): Promise<void> {
    const quiz = await this.ctx.storage.get<{ kind?: string }>(KNOW_ME_STORAGE_KEY);
    if (quiz?.kind === "know-me") return this.quizRoom().alarm();
    const duel = await this.ctx.storage.get<{ kind?: string }>(WORD_DUEL_STORAGE_KEY);
    if (duel?.kind === "word-duel") return this.duelRoom().alarm();
    const room = await this.ctx.storage.get<BattleRoomState>("room");
    if (!room) return;
    if (!isPublicRoom(room)) {
      await this.expireRoom(1008, "Room not found");
      return;
    }
    const now = Date.now();
    this.closeExpiredPreJoinSockets(now);
    if (room.deadline > now + 50) {
      await this.scheduleAlarm(room, now);
      return;
    }

    if (room.phase === "question") {
      await this.reveal(room);
      return;
    }
    if (room.phase === "reveal") {
      room.currentQ += 1;
      if (room.currentQ >= room.questions.length) {
        room.phase = "finished";
        room.deadline = Date.now() + FINISHED_TTL_MS;
        await this.save(room);
        this.broadcast({ type: "game-end", roomState: this.snapshot(room) });
      } else {
        await this.startQuestion(room);
      }
      return;
    }

    await this.expireRoom();
  }

  private async join(
    socket: WebSocket,
    room: BattleRoomState,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const attachment = this.socketAttachment(socket);
    if (attachment.playerId) return;
    if (room.phase !== "lobby") {
      this.rejectSocket(socket, "Battle already started");
      return;
    }
    if (room.players.length >= MAX_PLAYERS) {
      this.rejectSocket(socket, "Room is full");
      return;
    }
    if (String(payload.code || "").trim().toUpperCase() !== room.code) {
      this.rejectSocket(socket, "Invalid room code");
      return;
    }

    const name = [...String(payload.name || "")
      .normalize("NFKC")
      .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "")
      .trim()
      .replace(/\s+/gu, " ")]
      .slice(0, 20)
      .join("");
    if (!name) {
      this.rejectSocket(socket, "Player name is required");
      return;
    }

    const isHost = payload.hostId === room.hostToken && !room.players.some((player) => player.isHost);
    const player: BattlePlayer = {
      id: crypto.randomUUID(),
      name,
      score: 0,
      streak: 0,
      isHost,
    };
    room.players.push(player);
    socket.serializeAttachment({ ...attachment, playerId: player.id } satisfies SocketAttachment);
    await this.save(room);
    this.send(socket, { type: "joined", playerId: player.id, isHost });
    this.broadcast({ type: "room-update", roomState: this.snapshot(room) });
  }

  private async startQuestion(room: BattleRoomState): Promise<void> {
    room.phase = "question";
    room.answers = {};
    room.questionStartTime = Date.now();
    room.deadline = room.questionStartTime + QUESTION_TIME_MS;
    await this.save(room);
    const question = room.questions[room.currentQ];
    if (!question) {
      await this.expireRoom();
      return;
    }
    this.broadcast({
      type: "question",
      roomState: this.snapshot(room),
      question: {
        index: room.currentQ,
        total: room.questions.length,
        text: question.question,
        options: question.options,
      },
      timeMs: QUESTION_TIME_MS,
    });
  }

  private async submitAnswer(
    room: BattleRoomState,
    player: BattlePlayer,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (room.phase !== "question" || room.answers[player.id]) return;
    const now = Date.now();
    if (now >= room.deadline) {
      await this.reveal(room);
      return;
    }
    const answerIndex = Number(payload.answerIndex);
    if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex > 3) return;
    room.answers[player.id] = {
      answerIndex,
      timeMs: Math.min(QUESTION_TIME_MS, Math.max(0, now - room.questionStartTime)),
    };
    await this.save(room);
    const answeredCount = Object.keys(room.answers).length;
    this.broadcast({ type: "answer-count", answeredCount, totalPlayers: room.players.length });
    if (answeredCount >= room.players.length) await this.reveal(room);
  }

  private async reveal(room: BattleRoomState): Promise<void> {
    if (room.phase !== "question") return;
    const question = room.questions[room.currentQ];
    if (!question) {
      await this.expireRoom();
      return;
    }

    for (const player of room.players) {
      const answer = room.answers[player.id];
      if (answer?.answerIndex === question.correctIndex) {
        const speedBonus = Math.round((1 - Math.min(1, answer.timeMs / QUESTION_TIME_MS)) * 50);
        player.streak += 1;
        const multiplier = player.streak >= 3 ? 2 : player.streak >= 2 ? 1.5 : 1;
        player.score += Math.round((100 + speedBonus) * multiplier);
      } else {
        player.streak = 0;
      }
    }

    room.phase = "reveal";
    room.deadline = Date.now() + REVEAL_TIME_MS;
    await this.save(room);
    this.broadcast({
      type: "reveal",
      roomState: this.snapshot(room),
      correctIndex: question.correctIndex,
      correctAnswer: question.answer,
    });
  }

  private snapshot(room: BattleRoomState) {
    const players = [...room.players]
      .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
      .map(({ isHost: _isHost, ...player }) => player);
    return {
      code: room.code,
      category: room.category,
      difficulty: room.difficulty,
      phase: room.phase,
      currentQ: room.currentQ,
      totalQ: room.questions.length,
      hostId: room.players.find((player) => player.isHost)?.id || null,
      players,
      answeredCount: Object.keys(room.answers).length,
      totalPlayers: room.players.length,
    };
  }

  private async save(room: BattleRoomState): Promise<void> {
    await this.ctx.storage.put("room", room);
    await this.scheduleAlarm(room);
  }

  private send(socket: WebSocket, payload: unknown): void {
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      // The close callback will remove stale sockets.
    }
  }

  private socketAttachment(socket: WebSocket): SocketAttachment {
    try {
      return (socket.deserializeAttachment() as SocketAttachment | null) || {};
    } catch {
      return {};
    }
  }

  private consumeMessageAllowance(socket: WebSocket, now = Date.now()): boolean {
    const attachment = this.socketAttachment(socket);
    const currentWindow = attachment.messageWindowStartedAt;
    const isCurrentWindow = typeof currentWindow === "number"
      && currentWindow <= now
      && currentWindow + MESSAGE_RATE_WINDOW_MS > now;
    const messageCount = isCurrentWindow ? (attachment.messageCount || 0) + 1 : 1;
    socket.serializeAttachment({
      ...attachment,
      messageWindowStartedAt: isCurrentWindow ? currentWindow : now,
      messageCount,
    } satisfies SocketAttachment);
    if (messageCount <= MAX_MESSAGES_PER_WINDOW) return true;
    this.rejectSocket(socket, "Too many messages");
    return false;
  }

  private closeExpiredPreJoinSockets(now: number): void {
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = this.socketAttachment(socket);
      if (attachment.playerId) continue;
      if (
        typeof attachment.connectedAt === "number"
        && attachment.connectedAt + PREJOIN_TTL_MS > now
      ) {
        continue;
      }
      try {
        socket.close(1008, "Join timed out");
      } catch {
        // Ignore already closed sockets.
      }
    }
  }

  private async scheduleAlarm(room: BattleRoomState, now = Date.now()): Promise<void> {
    let nextAlarm = room.deadline;
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = this.socketAttachment(socket);
      if (attachment.playerId || typeof attachment.connectedAt !== "number") continue;
      const joinDeadline = attachment.connectedAt + PREJOIN_TTL_MS;
      if (joinDeadline > now) nextAlarm = Math.min(nextAlarm, joinDeadline);
    }
    await this.ctx.storage.setAlarm(nextAlarm);
  }

  private rejectSocket(socket: WebSocket, message: string): void {
    this.send(socket, {
      type: "error",
      code: BATTLE_ERROR_CODES[message] || "BATTLE_ERROR",
      message,
    });
    try {
      socket.close(1008, message);
    } catch {
      // Ignore already closed sockets.
    }
  }

  private closeSockets(code: number, reason: string): void {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.close(code, reason);
      } catch {
        // Ignore already closed sockets.
      }
    }
  }

  private broadcast(payload: unknown): void {
    const message = JSON.stringify(payload);
    for (const socket of this.ctx.getWebSockets()) {
      if (!this.socketAttachment(socket).playerId) continue;
      try {
        socket.send(message);
      } catch {
        // The close callback will remove stale sockets.
      }
    }
  }

  private async expireRoom(code = 1000, reason = "Room expired"): Promise<void> {
    this.closeSockets(code, reason);
    await this.ctx.storage.deleteAll();
  }
}
