'use strict';

const { expect } = require('chai');
const { registerUsedResource } = require('../lib/usedResources');

/**
 * Adapter-Ersatz: zeichnet Aufrufe von registerUsedResource und Warnungen auf.
 *
 * @param {object} opt  {feature: Antwort von supportsFeature, fehler: Fehler, mit dem registerUsedResource ablehnt, ohneApi: keine Methode}
 * @returns {object} Ersatz-Adapter
 */
function adapter(opt = {}) {
    const a = {
        aufrufe: [],
        warnungen: [],
        log: { warn: m => a.warnungen.push(m) },
        supportsFeature: name => (name === 'CONTROLLER_USED_RESOURCES' ? opt.feature !== false : false),
    };
    if (!opt.ohneApi) {
        a.registerUsedResource = async (type, data) => {
            a.aufrufe.push({ type, data });
            if (opt.fehler) {
                throw opt.fehler;
            }
        };
    }
    return a;
}

describe('Belegte Ports an den js-controller melden (lib/usedResources)', () => {
    it('meldet den Port, wenn der js-controller die Liste führt', async () => {
        const a = adapter();
        const ok = await registerUsedResource(a, 'tcpPort', { port: 1888 });
        expect(ok).to.equal(true);
        expect(a.aufrufe).to.deep.equal([{ type: 'tcpPort', data: { port: 1888 } }]);
        expect(a.warnungen).to.deep.equal([]);
    });

    it('tut nichts bei einem js-controller ohne die Funktion (vor 8)', async () => {
        const a = adapter({ feature: false });
        expect(await registerUsedResource(a, 'tcpPort', { port: 1888 })).to.equal(false);
        expect(a.aufrufe).to.deep.equal([]);
        const b = adapter({ ohneApi: true });
        expect(await registerUsedResource(b, 'tcpPort', { port: 1888 })).to.equal(false);
        const c = { log: { warn: () => {} } };
        expect(await registerUsedResource(c, 'tcpPort', { port: 1888 })).to.equal(false);
    });

    it('wirft nie: eine Ablehnung des Hosts landet nur als Warnung im Log', async () => {
        const a = adapter({ fehler: new Error('Timeout exceeded') });
        const ok = await registerUsedResource(a, 'tcpPort', { port: 1888 });
        expect(ok).to.equal(false);
        expect(a.warnungen).to.have.length(1);
        expect(a.warnungen[0]).to.contain('1888').and.to.contain('Timeout exceeded');
    });
});
