class StampCustomAttribute {
  attached() {
    document.title = 'Stamped';
  }
}

// Keep this view alive even when convention processing is disabled.
export class PeerHost {
  static $au = {
    type: 'custom-element',
    name: 'peer-host',
    template: '<p stamp>Peer</p>',
    dependencies: [StampCustomAttribute],
  };
}
