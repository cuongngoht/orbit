// THE INSTALLATION'S MICROSOFT APP, AS THE PAGES ASK FOR IT (0.9.0, ADR 0067 F9; Settings › Connections › Microsoft Teams).
// Only whoever set Orbit Web up may change it; a change names the version it was made against (`If-Match`; 0: there is none
// yet).
import type { MicrosoftAppView, MicrosoftCertificateView, SaveMicrosoftApp } from "@orbit-web/contracts";
import { get, ifMatch, send } from "../../services/api";

const APP = "/api/microsoft/app";

export const microsoftApp = {
  read: (signal?: AbortSignal) => get<MicrosoftAppView>(APP, signal),
  save: (ids: SaveMicrosoftApp, version: number) => send<MicrosoftAppView>("PUT", APP, ids, ifMatch(version)),
  // Another certificate, waiting to be put on the app beside the one in use.
  renew: (version: number) => send<MicrosoftAppView>("POST", `${APP}/certificates`, undefined, ifMatch(version)),
  // The file a person uploads: the certificate, never its key.
  file: (c: MicrosoftCertificateView): string => `${APP}/certificates/${encodeURIComponent(c.id)}/file`,
  check: () => send<MicrosoftAppView>("POST", `${APP}/check`),
  remove: (version: number) => send<MicrosoftAppView>("DELETE", APP, undefined, ifMatch(version)),
};
