import * as THREE from 'three';
import { VrmBody } from '/dist-multi/vrm.js';

// Use the same Room loader and renderer settings as /jobs, once. Its fit
// rig is just a reference point: no actor owns or moves the shared camera.
export async function mountSceneRoom(spec, scene, camera, renderer, aspect, gauge) {
  const owner = new VrmBody();
  await owner.setRoom(spec);
  const room = owner.room; // runtime field in the existing dist-multi bundle
  if (!room) throw new Error('dist-multi is missing the shared room rig');
  const rig = new THREE.Group();
  room.mount(scene, rig, gauge);
  room.prepare(renderer, scene);
  room.frame(camera, rig, aspect, spec.view, { x: 0, y: 0, s: 1 });
  const { stand, facingY, unitsPerMeter } = room.info, [x, y, z] = stand;
  const shadows = [];
  scene.traverse(o => { if (o.isLight && o.shadow) shadows.push(o.shadow); });
  const { character, supersample } = room.cfg;
  renderer.setPixelRatio(supersample);
  if (character.ambient) scene.add(new THREE.AmbientLight(0xffffff, character.ambient));
  if (character.directional) {
    const light = new THREE.DirectionalLight(0xffffff, character.directional);
    light.position.set(1, 1, 1).normalize();
    scene.add(light);
  }
  return {
    info: room.info, facing: facingY, units: unitsPerMeter,
    // the room's camera for a view {x, y, zoom, pitch, yaw, lens} (what /jobs does every frame); any camera object, so a scratch one answers "where was it at t"
    view(cam, v) { room.frame(cam, rig, aspect, v, { x: 0, y: 0, s: 1 }); },
    roomConfig: () => owner.roomConfig(),
    fit(actor, front) {
      const st = room.cfg.stand;
      const scale = unitsPerMeter * st.characterScale * (st.characterHeightM === null ? 1 : st.characterHeightM / actor.gauge.height) * actor.place.scale;
      // Use slots for left/right spacing and rows; authored cues may instead
      // start at an explicit room anchor and bypass the slot offset.
      const u = (actor.place.cx - 0.5) * 4 * unitsPerMeter, v = (actor.place.z < front ? -0.8 : 0) * unitsPerMeter;
      const c = Math.cos(facingY), s = Math.sin(facingY);
      room.characterShadows(actor.vrm.scene);
      room.characterLook(actor.vrm.scene);
      return { scale, origin: new THREE.Vector3(x + c*u + s*v, y, z - s*u + c*v) };
    },
    dispose() {
      owner.dispose();
      scene.environment = null;
      for (const shadow of shadows) shadow.dispose();
    },
  };
}
