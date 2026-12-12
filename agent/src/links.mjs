// Links people click: the GoHighLevel app origin is config (white-label agencies have their own).
import { config } from './config.mjs';

export const workflowLink = (locationId, id, origin = config().app_origin) =>
  `https://${origin}/v2/location/${locationId}/automation/workflow/${id}`;
