import { DriveTransport } from "./drive";
import { DropboxTransport } from "./dropbox";
import {
  accessToken,
  hasGoogleAccess,
  forgetGoogleAccess,
} from "./google-auth";
import {
  dropboxToken,
  hasSavedDropboxAccess,
  hasDropboxAccess,
  invalidateDropboxAccess,
} from "./dropbox-auth";
import type { CloudProvider, CloudTransport } from "./cloud-transport";
export const cloudName = (provider: CloudProvider = "drive") =>
  provider === "dropbox" ? "Dropbox" : "Google Drive";
export const hasCloudAccess = (provider: CloudProvider = "drive") =>
  provider === "dropbox" ? hasDropboxAccess() : hasGoogleAccess();
export const canSyncCloud = (provider: CloudProvider = "drive") =>
  provider === "dropbox"
    ? Promise.resolve(hasDropboxAccess() || hasSavedDropboxAccess())
    : Promise.resolve(hasGoogleAccess());
export const forgetCloudAccess = (provider: CloudProvider = "drive") =>
  provider === "dropbox" ? invalidateDropboxAccess() : forgetGoogleAccess();
export const cloudTransport = (
  provider: CloudProvider = "drive",
): CloudTransport =>
  provider === "dropbox"
    ? new DropboxTransport(dropboxToken)
    : new DriveTransport(accessToken);
