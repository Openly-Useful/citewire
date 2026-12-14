// Render deterministic example data without a database or network access.
import { buildReport } from './dashboard/report.js';
import { renderDashboard } from './dashboard/render.js';
import { demoEvents, demoOptions, demoReach } from './dashboard/demo.js';
process.stdout.write(renderDashboard({...buildReport(demoEvents(), demoOptions),reach:demoReach}, { snapshot: true }));
