import type { Config } from './config.ts';
import { Dispatcher } from './dispatcher.ts';
import { SafetyGate } from './gate/gate.ts';
import { createHandler, type App } from './api/router.ts';
import { cardRoutes } from './api/routes-cards.ts';
import { chatRoutes } from './api/routes-chat.ts';
import { coreRoutes } from './api/routes-core.ts';
import { supportRoutes } from './api/routes-support.ts';
import { personalRoutes } from './api/routes-personal.ts';
import { connectionRoutes } from './connections.ts';
import { studioRoutes } from './studio.ts';
import { briefRoutes } from './briefs.ts';
import { dashboardRoutes } from './dashboards.ts';
import { groupRoutes } from './api/routes-groups.ts';
import { promptRoutes } from './api/routes-prompts.ts';
import type { Runner } from './runner/types.ts';

export function createApp(cfg: Config, runner: Runner): App & { handle: ReturnType<typeof createHandler> } {
  const gate = new SafetyGate(cfg);
  const dispatcher = new Dispatcher(cfg, runner, gate);
  const app: App = { cfg, dispatcher, gate };
  const handle = createHandler(app, [...supportRoutes, ...personalRoutes, ...connectionRoutes, ...studioRoutes, ...briefRoutes, ...dashboardRoutes, ...coreRoutes, ...chatRoutes, ...cardRoutes, ...groupRoutes, ...promptRoutes]);
  return { ...app, handle };
}
