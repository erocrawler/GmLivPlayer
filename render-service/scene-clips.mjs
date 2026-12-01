import { clipWindow, clipAt } from './scene-motion.mjs';

// Loaded once per asset; retargeted and sampled independently for each VRM.
export function animationLoader() {
  let api;
  const cache = new Map();
  return async (file) => {
    api ??= Promise.all([import('three/examples/jsm/loaders/GLTFLoader.js'), import('@pixiv/three-vrm-animation')])
      .then(([{ GLTFLoader }, lib]) => ({ loader: new GLTFLoader().register(p => new lib.VRMAnimationLoaderPlugin(p)), createClip: lib.createVRMAnimationClip }));
    const { loader, createClip } = await api;
    if (!cache.has(file)) cache.set(file, loader.loadAsync('/assets/anim/' + encodeURIComponent(file)).then(gltf => {
      const animation = gltf.userData.vrmAnimations?.[0];
      if (!animation) throw new Error('no VRM animation in ' + file);
      return animation;
    }));
    const animation = await cache.get(file);
    return vrm => createClip(animation, vrm);
  };
}

const LOWER = /^(hips|(left|right)(UpperLeg|LowerLeg|Foot|Toes))$/;
export async function actorClips(vrm, cues, load) {
  const bones = new Map(Object.entries(vrm.humanoid.normalizedHumanBones)
    .map(([key, { node }]) => [node.name, { node, lower: LOWER.test(key) }]));
  const clips = [];
  for (const layer of [undefined, 'upper']) {
    const own = cues.filter(c => c.layer === layer);
    const opening = own.findLastIndex(c => c.t <= 0);
    for (let i = 0; i < own.length; i++) {
      const c = own[i], create = await load(c.file), clip = create(vrm);
      if (!(clip.duration > 0)) throw new Error('empty VRM animation: ' + c.file);
      const tracks = clip.tracks.flatMap(track => {
        const j = track.name.lastIndexOf('.'), bone = bones.get(track.name.slice(0, j)), prop = track.name.slice(j + 1);
        // Keep VRMA expression/look-at tracks off the dialogue-controlled face.
        if (!bone || !['position', 'quaternion'].includes(prop) || (layer && (bone.lower || prop !== 'quaternion'))) return [];
        const target = bone.node[prop];
        return [{ prop, target, sample: target.clone(), interp: track.createInterpolant() }];
      });
      if (!tracks.length) throw new Error('no supported ' + (layer || 'body') + ' tracks in ' + c.file);
      clips.push({ ...clipWindow(c, clip.duration, own[i + 1], i === opening), tracks });
    }
  }
  const bases = new Map(clips.flatMap(c => c.tracks.map(({ target }) => [target, target.clone()])));
  return {
    activeBody: t => clips.some(c => !c.layer && clipAt(c, t).weight > 0),
    apply(t) {
      for (const [target, saved] of bases) saved.copy(target);
      // The newest body clip blends over the previous pose. Upper comes last,
      // so it can wave while the underlying walk still owns the legs.
      for (const c of clips) {
        const { time, weight } = clipAt(c, t);
        if (!weight) continue;
        for (const { prop, target, sample, interp } of c.tracks) {
          sample.fromArray(interp.evaluate(time));
          if (prop === 'quaternion') target.slerp(sample, weight);
          else target.lerp(sample, weight);
        }
      }
    },
    // vrm.update() has copied normalized poses to the raw skeleton. Restore
    // only normalized tracks so the next frame starts on a fresh base pose.
    restore() { for (const [target, saved] of bases) target.copy(saved); },
  };
}
