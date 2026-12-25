import { isPosition } from 'places-shared/services';
import { arrayOf, isFiniteNumber, isText, optional, shape } from 'places-shared/utils';

const step = shape({
  from_index: isFiniteNumber, to_index: isFiniteNumber, distance: optional(isFiniteNumber),
  name: optional(isText), surface: optional(isText), road_class: optional(isText),
});
const legData = arrayOf(shape({ steps: optional(arrayOf(step)), elevation: optional(arrayOf(isFiniteNumber)) }));
const line = arrayOf(isPosition);

export function geoapifyLegs(geometry: unknown, properties: unknown) {
  const lines = line(geometry) ? [geometry] : arrayOf(line)(geometry) ? geometry : [];
  const legs = legData(properties) ? properties : [];
  const coordinates: number[][] = [];
  const steps = lines.flatMap((positions, index) => {
    const leg = legs[index];
    const previous = coordinates[coordinates.length - 1];
    const skip = previous && previous[0] === positions[0]?.[0] && previous[1] === positions[0]?.[1] ? 1 : 0;
    const offset = coordinates.length - skip;

    for (let i = skip; i < positions.length; i++) {
      const height = leg?.elevation?.[i];
      const point = positions[i];

      coordinates.push(height === undefined ? point : [point[0], point[1], height]);
    }
    return (leg?.steps ?? []).map(item => ({
      ...item, from: offset + item.from_index, to: offset + item.to_index,
    }));
  });

  return { coordinates, steps };
}
