// Filter group "mimik": filters that react to the face. Read CONTRACT.md first; shared shapes and sprites are in mimik/art.js.
import { rainbow } from './mimik/rainbow.js';
import { bubbles } from './mimik/bubbles.js';
import { shades } from './mimik/shades.js';
import { hearts } from './mimik/hearts.js';
import { hat } from './mimik/hat.js';
import { butterflies } from './mimik/butterflies.js';
import { robot } from './mimik/robot.js';
import { snacks } from './mimik/snacks.js';
import { headball } from './mimik/headball.js';

export const filters = [rainbow, robot, hat, snacks, shades, butterflies, hearts, bubbles, headball];
