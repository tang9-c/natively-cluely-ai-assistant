export type ReplyKey = { sessionGeneration: string; triggerId: string; version: number };
export type ReplyCard = ReplyKey & { reply: string; expiresAt: number };
export type ReplyEvent = {type: 'show'; card: ReplyCard} | {type: 'retract'; key: ReplyKey};
