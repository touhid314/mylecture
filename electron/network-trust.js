import * as tls from 'node:tls';

// Include roots trusted by the operating system, such as managed workplace CAs.
// Keep Node's existing roots and normal certificate verification.
if (typeof tls.getCACertificates === 'function' && typeof tls.setDefaultCACertificates === 'function') {
  try {
    const systemRoots = tls.getCACertificates('system');
    if (systemRoots.length) tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...systemRoots]);
  } catch (error) {
    console.warn('Could not load system certificate authorities:', error.message);
  }
}
