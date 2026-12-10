import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, net, protocol } from 'electron';

export const APP_SCHEME = 'app';
export const APP_HOST = 'local';

export const overlayUrl = `${APP_SCHEME}://${APP_HOST}/overlay/overlay.html`;
export const settingsUrl = `${APP_SCHEME}://${APP_HOST}/settings/settings.html`;
export const mediaWidgetUrl = `${APP_SCHEME}://${APP_HOST}/media-widget/media-widget.html`;

function appPath() {
  return app.getAppPath();
}

export function srcPath(...segments) {
  return path.join(appPath(), 'src', ...segments);
}

// Assets live inside the asar, which Electron's image and file layers read fine.
export function assetPath(...segments) {
  return path.join(appPath(), 'assets', ...segments);
}

// The .ps1 files cannot run from inside an asar archive — PowerShell needs a
// real path on disk — so electron-builder unpacks them. Swapping the archive
// name for its unpacked sibling is a no-op in dev, where appPath is the source
// tree and there is no asar to swap.
export function scriptPath(name) {
  const root = appPath();
  const asarName = 'app.asar';
  const unpacked = root.endsWith(asarName)
    ? `${root.slice(0, -asarName.length)}app.asar.unpacked`
    : root;
  return path.join(unpacked, 'src', 'ps', name);
}

export function extensionPath() {
  const root = app.getAppPath();
  return root.endsWith('app.asar')
    ? path.join(process.resourcesPath, 'extension')
    : path.join(root, 'src', 'extension');
}
export function rendererRoot() {
  return path.join(appPath(), 'src', 'renderer');
}

// Must run before app is ready.
export function registerAppScheme() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
      },
    },
  ]);
}

// Serves the renderer over a real origin instead of file://. Two reasons this
// matters: CSP 'self' is unreliable against an opaque file:// origin, and a
// standard scheme makes the renderer's ES module imports resolve exactly like
// they do in a browser (including ../shared/).
// Served on every document that comes out of app://. The overlay declares the
// same policy in a meta tag; the settings panel declared nothing at all, and it
// is the page that renders provider-supplied song titles and lyric text. A
// header covers both (and any page added later) without touching the markup.
// 'unsafe-inline' for styles only: the panel sets inline style attributes and
// builds its rows with innerHTML; scripts stay restricted to files on this
// scheme, so an injected <script> still does nothing.
const DOCUMENT_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "frame-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export function installAppSchemeHandler() {
  const root = path.resolve(rendererRoot());
  const fence = root + path.sep;
  protocol.handle(APP_SCHEME, async (request) => {
    let rel;
    try {
      rel = decodeURIComponent(new URL(request.url).pathname).replace(/^\/+/, '');
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    const target = path.resolve(root, rel);
    if (!target.startsWith(fence)) return new Response('Forbidden', { status: 403 });
    let res;
    try {
      res = await net.fetch(pathToFileURL(target).toString());
    } catch {
      return new Response('Not Found', { status: 404 });
    }
    const headers = new Headers(res.headers);
    headers.set('Content-Security-Policy', DOCUMENT_CSP);
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  });
}



