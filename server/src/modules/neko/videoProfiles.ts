// Keep both encoders at the desktop aspect ratio. Neko starts each one on demand.
function vp8(fps: number, bitrate: number, threads: number) {
  return {
    fps: String(fps),
    show_pointer: true,
    gst_encoder: 'vp8enc',
    gst_params: {
      'target-bitrate': `round(${bitrate})`,
      'cpu-used': '5',
      'end-usage': 'cbr',
      threads: String(threads),
      deadline: '1',
      'keyframe-max-dist': String(fps),
      'buffer-size': '500',
      'buffer-initial-size': '150',
      'buffer-optimal-size': '250',
    },
  };
}

export const videoProfiles = {
  main: vp8(25, 2_000_000, 4),
  mobile: { ...vp8(15, 550_000, 2), width: '768', height: '432' },
};
