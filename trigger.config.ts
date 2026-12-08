// Trigger.dev v4 config for every background job: media renders and the publishing engine.
// Not deployed yet (no account). Deploying also needs ffmpeg in the image:
// add the ffmpeg build extension from @trigger.dev/build (not installed yet) under `build.extensions`.
import { defineConfig } from '@trigger.dev/sdk';

const project = process.env.TRIGGER_PROJECT_REF;
if (!project) throw new Error('TRIGGER_PROJECT_REF is not set');

export default defineConfig({
  project,
  dirs: ['./packages/media/src/trigger', './packages/engine/src/trigger'],
  maxDuration: 3600,
});
