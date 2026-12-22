import { obj, type Static, str } from "@earendil-works/pi-roam/v1";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { remoteSessions } from "./plugin.ts";

const id = str({ min: 1, max: 200 });
const subject = obj({ peer: id, session: id });
export type RemoteSubject = Static<typeof subject>;
export const RemoteMention = defineMentionType(remoteSessions.id("sessions"), subject);
