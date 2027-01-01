// What the three tests with the real Caddy share. They need Docker and run only with CADDY_TEST=1.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './with-bridge.mjs';

// the one the origin image is built from
export const CADDY_IMAGE = /^FROM (\S+)/m.exec(fs.readFileSync(path.join(ROOT, 'Caddy.Dockerfile'), 'utf8'))[1];
// Docker Desktop and OrbStack hand a container's requests to this machine's localhost. On Linux, as in the CI, they arrive
// from Docker's network, so there the stand-ins listen on every address.
export const HOST = process.env.CI ? '0.0.0.0' : '127.0.0.1';
export const HOST_ARGS = ['--add-host=host.docker.internal:host-gateway'];
export const listen = (server) => new Promise((r) => server.listen(0, HOST, () => r(server.address().port)));
