// Filter group "hintergrund": what is behind the person. The machinery is in hintergrund/world.js, one file per scene.
import { blurs } from './hintergrund/blur.js';
import { space } from './hintergrund/space.js';
import { underwater } from './hintergrund/underwater.js';
import { winter } from './hintergrund/winter.js';
import { beach } from './hintergrund/beach.js';
import { castleWorld } from './hintergrund/castle.js';
import { fireflies } from './hintergrund/fireflies.js';
import { clouds } from './hintergrund/clouds.js';

export const filters = [...blurs, space, underwater, winter, beach, castleWorld, fireflies, clouds];
