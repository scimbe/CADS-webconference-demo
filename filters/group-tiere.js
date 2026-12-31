// Filter group "tiere". Read CONTRACT.md first; worked examples are in reference.js.
import { animals } from './tiere/animals.js';
import { costumes } from './tiere/costumes.js';
import { fables } from './tiere/fables.js';

export const filters = [...animals, ...fables, ...costumes];
