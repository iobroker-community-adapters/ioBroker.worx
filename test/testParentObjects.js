"use strict";

const { expect } = require("chai");
const Json2iob = require("json2iob");
const helper = require("../lib/helper");

const serial = "SN";

/**
 * Minimal in-memory adapter, only the object functions are relevant here
 */
function createAdapter() {
    const objects = { [serial]: { type: "device", common: { name: "Mower" }, native: {} } };
    const log = () => {};
    const setObject = async (id, obj) => {
        objects[id] = obj;
    };
    const setObjectNotExists = async (id, obj) => {
        objects[id] = objects[id] || obj;
    };
    const getObject = async id => objects[id] || null;
    const noop = async () => {};
    return {
        objects,
        namespace: "worx.0",
        log: { silly: log, debug: log, info: log, warn: log, error: log },
        createParentChannels: helper.createParentChannels,
        setObject,
        setObjectAsync: setObject,
        extendObject: setObject,
        extendObjectAsync: setObject,
        setObjectNotExists,
        setObjectNotExistsAsync: setObjectNotExists,
        getObject,
        getObjectAsync: getObject,
        setState: noop,
        setStateAsync: noop,
    };
}

function missingParents(objects) {
    const missing = new Set();
    for (const id of Object.keys(objects)) {
        const parts = id.split(".");
        while (parts.length > 1) {
            parts.pop();
            if (!objects[parts.join(".")]) {
                missing.add(parts.join("."));
            }
        }
    }
    return [...missing];
}

describe("createParentChannels", () => {
    it("creates a parent object for every state", async () => {
        const adapter = createAdapter();
        const json2iob = new Json2iob(adapter);
        const product = {
            id: 1,
            code: "WR000E",
            accessories: ["ultrasonic", "radio_link"],
            capabilities: ["lock", "rain_delay"],
        };
        const raw = {
            serial_number: serial,
            capabilities: ["lock", "rain_delay"],
            last_status: { payload: { cfg: { sc: { slots: [{ d: 0, s: 360 }] } } } },
        };

        await adapter.createParentChannels(`${serial}.product`, product);
        await json2iob.parse(`${serial}.product`, product, {
            write: false,
            forceIndex: true,
            channelName: "Mower product and board Info",
            autoCast: true,
        });
        await adapter.createParentChannels(`${serial}.rawMqtt`, raw);
        await json2iob.parse(`${serial}.rawMqtt`, raw, {
            forceIndex: true,
            preferedArrayName: "",
            channelName: "All raw data of the mower",
        });

        for (const id of ["product.accessories", "product.capabilities", "rawMqtt.capabilities"]) {
            const parent = `${serial}.${id}`;
            expect(adapter.objects[parent]).to.have.property("type", "channel");
            expect(
                Object.keys(adapter.objects).some(
                    child => child.startsWith(`${parent}.`) && adapter.objects[child].type === "state",
                ),
            ).to.equal(true);
        }
        expect(missingParents(adapter.objects)).to.deep.equal([]);
    });

    it("skips empty values and arrays of objects", async () => {
        const adapter = createAdapter();
        await adapter.createParentChannels(`${serial}.rawMqtt`, {
            accessories: [],
            features: {},
            sim: null,
            slots: [{ d: 0 }],
        });
        expect(Object.keys(adapter.objects)).to.deep.equal([serial]);
    });

    it("does not change existing objects", async () => {
        const adapter = createAdapter();
        const existing = { type: "folder", common: { name: "My name" }, native: {} };
        adapter.objects[`${serial}.rawMqtt.capabilities`] = existing;
        await adapter.createParentChannels(`${serial}.rawMqtt`, { capabilities: ["lock"] });
        expect(adapter.objects[`${serial}.rawMqtt.capabilities`]).to.equal(existing);
        expect(existing).to.deep.equal({ type: "folder", common: { name: "My name" }, native: {} });
    });
});
