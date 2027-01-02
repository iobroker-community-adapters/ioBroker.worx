"use strict";

/*
 * Created with @iobroker/create-adapter v2.3.0
 */

const utils = require("@iobroker/adapter-core");
const path = require("node:path");
const fs = require("node:fs");
const axios = require("axios");
const rateLimit = require("axios-rate-limit");
const Json2iob = require("json2iob");
const crypto = require("node:crypto");
const objects = require(`./lib/objects`);
const helper = require(`./lib/helper`);
const remoteMower = require(`./lib/remote`);
const not_allowed = 60000 * 10;
const mqtt_poll_max = 60000;
const poll_check = 1000; //1 sec.
const max_request = 20;
const category = "iobroker";
const access_json = ["01a58ec15db78660aa8f67251aeca1bd"];
const error_states = {
    0: "No error",
    1: "Trapped",
    2: "Lifted",
    3: "Wire missing",
    4: "Outside boundary",
    5: "Rain delay",
    6: "Close door to cut grass",
    7: "Close door to go home",
    8: "Blade motor fault",
    9: "Wheel motor fault",
    10: "Trapped timeout fault",
    11: "Upside down",
    12: "Battery low",
    13: "Wire reversed",
    14: "Charge error",
    15: "Home search timeout",
    16: "WiFi locked",
    17: "Battery over temperature",
    18: "Dummy model",
    19: "Battery trunk open timeout",
    20: "Wire signal out of sync",
    100: "Charging station docking error",
    101: "HBI error",
    102: "OTA upgrade error",
    103: "Map error",
    104: "Excessive slope",
    105: "Unreachable zone",
    106: "Unreachable charging station",
    107: "Calibration needed",
    108: "Insufficient sensor data",
    109: "Training start disallowed",
    110: "Camera error",
    111: "Lawn exploration required",
    112: "Mapping exploration failed",
    113: "RFID reader error",
    114: "Headlight error",
    115: "Missing charging station",
    116: "Blade height adjustment blocked",
    117: "Unsupported blade height",
    118: "Manual firrnware upgrade required",
    119: "Area limit exceeded",
    120: "Charging station undocking error",
};
const no_verification = [
    "borderCut",
    "startTime",
    "workTime",
    "oneTimeWithBorder",
    "oneTimeWorkTime",
    "reset_battery_time",
    "reset_blade_time",
    "firmware_update_start",
    "zones",
    "enabled_time",
    "add_timeslot",
    "oneTimeZones",
    "zone_id",
    "chargingStation",
    "borderDistance",
    "cutOverBorder",
    "cutOverBorderCloud",
    "zoneIdFrom",
    "zoneIdTo",
    "tagIdFrom",
    "tagIdTo",
    "zones_id",
    "zones_frequency",
    "zones_cutting",
    "zones_direction",
    "zones_height",
    "zones_height_fairway",
    "zones_overlapping",
    "notification",
];
const generateUuid = () => {
    return [4, 2, 2, 2, 6].map(group => crypto.randomBytes(group).toString("hex")).join("-");
};
const diff_time = 10000; // 10 seconds
const max_count = 5; // Difference of the last 10 logins > diff_time
const loginLength = 10;
const refreshLength = 10;
const errorLength = 10;

class Worx extends utils.Adapter {
    /**
     * @param {Partial<utils.AdapterOptions>} [options={}]
     */
    constructor(options) {
        super({
            ...options,
            name: "worx",
        });
        this.on("ready", this.onReady.bind(this));
        this.on("stateChange", this.onStateChange.bind(this));
        this.on("unload", this.onUnload.bind(this));
        this.deviceArray = [];
        this.laststatus = {};
        this.lasterror = {};
        this.week = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
        this.reLoginTimeout = null;
        this.refreshActivity = null;
        this.notifyAvailable = false;
        this.loadActivity = {};
        this.stateCheck = [];
        this.new_device = {};
        this.interruptCheck = {};
        this.userData = {
            id: 0,
            mqtt_newendpoint: "",
        };
        this.refreshTokenTimeout = null;
        this.refreshStartTokenTimeout = null;
        this.timeoutedgeCutDelay = null;
        this.updateInterval = null;
        this.updateFW = null;
        this.mqtt_blocking = 0;
        this.mqtt_restart = null;
        this.vision = {};
        this.isMqttConneted = false;
        this.poll_check_time = {};
        this.requestCounter = 0;
        this.reconnectCounter = 0;
        this.rainCounterInterval = {};
        this.requestCounterStart = Date.now();
        this.session = {};
        this.initConnection = true;
        this.mqttC = null;
        this.iot = null;
        this.mqtt = null;
        this.partyModusTimer = {};
        this.partyModusTimerCounter = {};
        this.lastRequest = {};
        this.remoteMower = null;
        this.mqtt_response_check = {};
        this.deviceType = {};
        this.deviceProtocol = {};
        this.iob_uuid = null;
        this.createDevices = helper.createDevices;
        this.createActivity = helper.createActivity;
        this.setStates = helper.setStates;
        this.cleanupRaw = helper.cleanupRaw;
        this.createParentChannels = helper.createParentChannels;
        this.createDataPoint = helper.createDataPoint;
        this.createMqttData = helper.createMqttData;
        this.checkObjects = helper.checkObjects;
        this.json2iob = new Json2iob(this);
        //this.cookieJar = new tough.CookieJar();
        //httpsAgent: new HttpsCookieAgent({
        //    cookies: {
        //        jar: this.cookieJar,
        //    },
        //}),
        this.appname = null;
        this.loginInfo = {
            loginCounter: 0,
            loginDiff: [],
            lastLoginTimestamp: 0,
            lastLoginDate: "",
            refreshCounter: 0,
            refreshHistory: [],
            lastRefreshTimestamp: 0,
            lastRefreshDate: "",
            nextRefreshTimestamp: 0,
            nextRefreshDate: "",
            lastError: "",
            errorHistory: [],
            errorCounter: 0,
            lastErrorTimestamp: 0,
            lastErrorDate: "",
        };
        this.rateLimit = {
            apiCounter: 0,
            apiLast: 0,
            apiTime: "",
            apiRequest: [],
            mqttDevice: {},
            mqttDay: "01-01",
            restartCount: 0,
            restartLast: 0,
            restartTime: "",
            day: "01-01",
        };
        this.modules = {};
        this.blocking = {
            block: false,
            start: 0,
            time: "",
            "retry-after": 0,
        };
        this.clouds = {
            worx: {
                url: "api.worxlandroid.com",
                loginUrl: "https://id.worx.com/",
                clientId: "150da4d2-bb44-433b-9429-3773adc70a2a",
                redirectUri: "com.worxlandroid.landroid://oauth-callback/",
                mqttPrefix: "WX",
            },
            kress: {
                url: "api.kress-robotik.com",
                loginUrl: "https://id.kress.com/",
                clientId: "931d4bc4-3192-405a-be78-98e43486dc59",
                redirectUri: "com.kress-robotik.mission://oauth-callback/",
                mqttPrefix: "KR",
            },
            landxcape: {
                url: "api.landxcape-services.com",
                loginUrl: "https://id.landxcape-services.com/",
                clientId: "dec998a9-066f-433b-987a-f5fc54d3af7c",
                redirectUri: "com.landxcape-robotics.landxcape://oauth-callback/",
                mqttPrefix: "LX",
            },
            ferrex: {
                url: "api.watermelon.smartmower.cloud",
                loginUrl: "https://id.watermelon.smartmower.cloud/",
                clientId: "10078D10-3840-474A-848A-5EED949AB0FC",
                redirectUri: "cloud.smartmower.watermelon://oauth-callback/",
                mqttPrefix: "FE",
            },
        };
    }

    /**
     * Is called when databases are connected and adapter received configuration.
     */
    async onReady() {
        if (this.config.rateLimitingMinute < 4 || this.config.rateLimitingMinute > 15) {
            this.config.rateLimitingMinute = 5;
            this.log.info(`Set rate limit to 10 minutes`);
        }
        this.iob_uuid = await this.getForeignObjectAsync(`system.meta.uuid`);
        this.requestClient = rateLimit(
            axios.create({
                withCredentials: true,
                timeout: 5000,
            }),
            {
                maxRequests: this.config.rateLimitingMinute,
                perMilliseconds: 60 * 1000 * 10,
                maxRPS: 4,
            },
        );
        if (this.config.restartLimitPerDay < 1 || this.config.restartLimitPerDay > 10) {
            this.config.restartLimitPerDay = 4;
            this.log.info(`Set daily restart rate limit to 4`);
        }
        if (this.config.mqttLimit < 1 || this.config.mqttLimit > 250) {
            this.config.mqttLimit = 50;
            this.log.info(`Set daily mqtt rate limit to 50`);
        }
        if (this.config.rateLimitingDay < 50 || this.config.rateLimitingDay > 180) {
            this.config.rateLimitingDay = 70;
            this.log.info(`Set daily request rate limit to 70`);
        }
        const block = await this.getStateAsync("blocking");
        if (block && block.val != null && typeof block.val === "string" && block.val.startsWith("{")) {
            const blockCount = JSON.parse(block.val);
            if (blockCount.start != null && Object.keys(blockCount).length === 4) {
                this.log.debug(`Use old blocking data!`);
                this.blocking = blockCount;
            }
        }
        this.isBlocked();
        const check_login = await this.getStateAsync("loginInfo");
        if (check_login && check_login.val != null && typeof check_login.val === "string") {
            const info = JSON.parse(check_login.val);
            if (info.refreshHistory != null) {
                this.log.debug(`Use old loginInfo data!`);
                this.loginInfo = info;
            }
        }
        const reqCount = await this.getStateAsync("rateLimit");
        if (reqCount && reqCount.val != null && typeof reqCount.val === "string" && reqCount.val.startsWith("{")) {
            const infoCount = JSON.parse(reqCount.val);
            if (infoCount.apiCounter != null && Object.keys(infoCount).length === 10) {
                this.log.debug(`Use old rateLimit data!`);
                this.rateLimit = infoCount;
            }
        }
        if (this.config.resetLogin) {
            this.loginInfo.loginDiff = [];
            this.loginInfo.loginCounter = 0;
            await this.setLoginInfo();
            this.log.info("Reset Login counter. Restarting now!");
            await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, {
                native: { resetLogin: false },
            });
        }
        const diffTime = new Date().getTime() - this.rateLimit.restartLast;
        if (diffTime > 24 * 60 * 1000 * 60) {
            this.rateLimit.restartCount = 0;
            this.rateLimit.restartLast = new Date().getTime();
            this.rateLimit.restartTime = new Date().toISOString();
        }
        if (this.rateLimit.restartCount > this.config.restartLimitPerDay) {
            this.log.warn(`The restart limit of ${this.config.restartLimitPerDay} per day has been reached.`);
            return;
        }
        ++this.rateLimit.restartCount;
        this.setRestartCount();
        if (await this.loginCounterCheck()) {
            this.log.error(`Login is blocked please check! Please reset the login counter in the instance settings!`);
            return;
        }
        this.loginInfo.refreshCounter = 0;
        this.loginInfo.refreshCounter = 0;
        this.loginInfo.errorCounter = 0;
        let configChanged = false;
        const instance = await this.getObjectAsync("session");
        if (instance && instance.native && instance.native.pw != "") {
            if (
                this.config.mail === instance.native.user &&
                this.config.password === this.decrypt(instance.native.pw)
            ) {
                this.log.debug(`User and password have not been changed!`);
                configChanged = true;
            } else {
                this.log.debug(`Save user and password!!`);
                this.setSession();
            }
            if (this.config.server === instance.native.server) {
                this.log.debug(`Server have not been changed!`);
            } else {
                if (configChanged) {
                    this.setSession();
                    configChanged = false;
                }
            }
        } else if (instance && instance.native) {
            this.log.debug(`Save mail and password!`);
            this.setSession();
        }
        this.notifyAvailable = await this.checkControllerRelease();
        if (this.config.server === "Remote") {
            this.remoteMower = new remoteMower(this.config, this, axios);
            const ip = this.config.ip;
            const pin = this.config.pin;
            if (ip && pin && pin.toString().match(/^\d{4}$/)) {
                this.remoteMower.start();
                this.appname = this.config.server;
            } else {
                this.log.error(`Please configure the Landroid Adapter`);
            }
            return;
        }
        if (this.config.mqttCon === "sdkv2") {
            try {
                this.iot = require("aws-iot-device-sdk-v2").iot;
                this.mqtt = require("aws-iot-device-sdk-v2").mqtt;
                this.log.info(`Use new aws-iot-device-sdk-v2.`);
            } catch (e) {
                this.iot = require("aws-iot-device-sdk").device;
                this.qos = { qos: 1 };
                this.log.warn(e);
                this.log.info(`Use old aws-iot-device-sdk. Please cleanup your System with iob fix !!!!`);
            }
        } else {
            this.iot = require("aws-iot-device-sdk").device;
            this.qos = { qos: 1 };
            this.log.info(`Use old aws-iot-device-sdk.`);
        }
        if (typeof this.config.edgeCutDelay != "number" || this.config.edgeCutDelay < 1000) {
            this.log.info(`Changed timeout for edgecut to 5000`);
            this.config.edgeCutDelay = 5000;
        }
        if (this.config.intervalCloud > 1440 || this.config.intervalCloud < 10) {
            this.log.warn(`Interval ${this.config.intervalCloud} is not allowed! Changed Interval to 30 Minutes!`);
            this.config.intervalCloud = 60;
        }
        this.interruptCheck["count_max"] = 5000;
        this.interruptCheck["count_time"] = 0;
        this.interruptCheck["count"] = 0;
        this.interruptCheck["last"] = 0;
        // Reset the connection indicator during startup
        this.setState("info.connection", false, true);

        if (!this.config.mail || !this.config.password) {
            this.log.error("Please set username and password in the instance settings");
            return;
        }

        this.log.info(`Login to ${this.config.server}`);
        let session = 0;
        if (configChanged) {
            session = await this.sessionCheck();
        }
        let session_check = false;
        if (session === 1) {
            const refreshToken = await this.refreshToken(false);
            if (refreshToken) {
                this.setState("info.connection", true, true);
                session_check = true;
                session = (this.session.expires_in - 200) * 1000;
            } else {
                session = 0;
            }
        }
        this.log.debug(`Session value: ${session}`);
        if (session === 0) {
            this.log.info(`Start login`);
            await this.login();
        }
        if (this.session.access_token) {
            await this.getDeviceList(false);
            //await this.updateDevices();
            await this.createMqttData();
            this.log.info("Start MQTT connection");
            await this.start_mqtt();
            this.updateFW = this.setInterval(
                async () => {
                    await this.updateFirmware();
                },
                24 * 60 * 1000 * 60,
            ); // 24 hour

            this.updateInterval = this.setInterval(
                async () => {
                    await this.updateDevices();
                },
                60 * this.config.intervalCloud * 1000,
            );

            if (!this.session.expires_in || this.session.expires_in < 200) {
                this.session.expires_in = 3600;
            }
            this.updateMqttData(true);

            if (session === 0) {
                this.setRefreshTokenInterval();
                if (!session_check) {
                    this.setLoginInfoData(this.session.expires_in);
                }
            } else {
                this.setState("info.connection", true, true);
                this.log.debug(`Start refreshTokenTimeout with ${session} ms!`);
                if (!session_check) {
                    this.setLoginInfoData(session);
                }
                this.refreshStartTokenTimeout = this.setTimeout(async () => {
                    this.refreshStartTokenTimeout = null;
                    await this.refreshToken(true);
                    this.setRefreshTokenInterval();
                }, session);
            }
            this.refreshActivity = this.setInterval(() => {
                this.createActivityLogStates(null, false);
            }, 60 * 1000); // 1 minutes
            await this.checkDeviceObjectTree();
            this.subscribeStates("*");
            this.checkObjects();
        }
    }

    async login() {
        if (this.isBlocked()) {
            return;
        }
        if (this.setRateLimit(`${this.clouds[this.config.server].loginUrl}oauth/token`)) {
            return;
        }
        // @ts-expect-error No Error
        const data = await this.requestClient({
            url: `${this.clouds[this.config.server].loginUrl}oauth/token`,
            method: "post",
            headers: {
                accept: "application/json",
                "content-type": "application/json",
            },
            data: JSON.stringify({
                client_id: this.clouds[this.config.server].clientId,
                username: this.config.mail,
                password: this.config.password,
                scope: "*",
                grant_type: "password",
            }),
        })
            .then(response => {
                const token = Object.assign({}, response.data);
                if (token) {
                    if (token.refresh_token) {
                        token.refresh_token = "unknown";
                    }
                    if (token.access_token) {
                        token.access_token = "unknown";
                    }
                }
                this.log.debug(JSON.stringify(token));
                if (response.headers) {
                    this.log.debug(`Login Header: ${JSON.stringify(response.headers)}`);
                }
                this.session = response.data;
                this.setSessionValue();
                this.setState("info.connection", true, true);
                this.log.info(`Connected to ${this.config.server} server`);
                if (this.loginInfo.loginDiff.length > loginLength) {
                    this.loginInfo.loginDiff.shift();
                }
                ++this.loginInfo.loginCounter;
                const diff = Date.now() - this.loginInfo.lastLoginTimestamp;
                // @ts-expect-error no error
                this.loginInfo.loginDiff.push(diff);
                this.loginInfo.lastLoginTimestamp = Date.now();
                this.loginInfo.lastLoginDate = new Date().toISOString();
                this.setLoginInfo();
            })
            .catch(error => {
                this.session = {};
                this.log.error(error);
                this.setDeleteSession();
                if (error.response) {
                    if (error.response.status === 429) {
                        this.log.info("The maximum number of requests has been reached!");
                        this.blocking.block = true;
                        this.blocking.start = new Date().getTime();
                        this.blocking.time = new Date().toISOString();
                        if (error.response.headers) {
                            this.log.error(`Login Header: ${JSON.stringify(error.response.headers)}`);
                            if (error.response.headers.ma) {
                                this.log.error(`Login ma: ${this.convertRetryAfter(error.response.headers.ma)}`);
                            }
                            if (error.response.headers["retry-after"]) {
                                this.log.error(
                                    `Login retry-after: ${this.convertRetryAfter(error.response.headers["retry-after"])}`,
                                );
                                this.blocking["retry-after"] = error.response.headers["retry-after"];
                            }
                        }
                    }
                    this.log.error(JSON.stringify(error.response.data));
                }
                this.setLoginErrorData(error);
            });
        return data;
    }

    isBlocked() {
        let isBlock = false;
        const blockTime = 24 * 60 * 1000 * 60;
        if (this.blocking.block) {
            const diff = new Date().getTime() - this.blocking.start;
            if (diff > blockTime) {
                this.blocking.start = 0;
                this.blocking.time = "";
                this.blocking.block = false;
            } else {
                this.log.info(`Requests are currently blocked!`);
                isBlock = true;
            }
        }
        this.setState(`blocking`, { val: JSON.stringify(this.blocking), ack: true });
        return isBlock;
    }

    async loginCounterCheck() {
        if (this.loginInfo.loginDiff.length > 0) {
            let count = 0;
            for (const diff of this.loginInfo.loginDiff) {
                if (diff < diff_time) {
                    ++count;
                } else {
                    count = 0;
                }
            }
            if (count > max_count) {
                return true;
            }
        }
        return false;
    }

    setLoginInfoData(session) {
        if (this.loginInfo.refreshHistory.length > refreshLength) {
            this.loginInfo.refreshHistory.shift();
        }
        // @ts-expect-error no error
        this.loginInfo.refreshHistory.push(Date.now());
        ++this.loginInfo.refreshCounter;
        this.loginInfo.lastRefreshTimestamp = Date.now();
        this.loginInfo.lastRefreshDate = new Date().toISOString();
        this.loginInfo.nextRefreshTimestamp = Date.now() + (session - 200) * 1000;
        this.loginInfo.nextRefreshDate = new Date(Date.now() + (session - 200) * 1000).toISOString();
        this.setLoginInfo();
    }

    setLoginErrorData(error) {
        if (this.loginInfo.errorHistory.length > errorLength) {
            this.loginInfo.errorHistory.shift();
        }
        // @ts-expect-error no error
        this.loginInfo.errorHistory.push(Date.now());
        this.loginInfo.lastError = error;
        ++this.loginInfo.errorCounter;
        this.loginInfo.lastErrorTimestamp = Date.now();
        this.loginInfo.lastErrorDate = new Date().toISOString();
        this.setLoginInfo();
    }

    async setLoginInfo() {
        await this.setState("loginInfo", { val: JSON.stringify(this.loginInfo), ack: true });
    }

    setMqttCounter(message, serial) {
        if (!this.rateLimit.mqttDevice[serial]) {
            this.rateLimit.mqttDevice[serial] = {
                mqttCount: 0,
                mqttLast: 0,
                mqttTime: "",
                mqttBlock: false,
                mqttRequest: [],
            };
        }
        if (this.rateLimit.mqttDay != this.getWeek()) {
            this.rateLimit.mqttDay = this.getWeek();
            for (const device in this.rateLimit.mqttDevice) {
                this.rateLimit.mqttDevice[device].mqttCount = 0;
                this.rateLimit.mqttDevice[device].mqttLast = 0;
                this.rateLimit.mqttDevice[device].mqttTime = "";
                this.rateLimit.mqttDevice[device].mqttBlock = false;
                this.rateLimit.mqttDevice[device].mqttRequest = [];
            }
        }
        ++this.rateLimit.mqttDevice[serial].mqttCount;
        const value = {
            count: this.rateLimit.mqttDevice[serial].mqttCount,
            message: message,
            time: new Date().toISOString(),
        };
        this.rateLimit.mqttDevice[serial].mqttLast = new Date().getTime();
        this.rateLimit.mqttDevice[serial].mqttTime = new Date().toISOString();
        this.rateLimit.mqttDevice[serial].mqttRequest.push(value);
        if (this.rateLimit.mqttDevice[serial].mqttCount > this.config.mqttLimit) {
            this.log.warn(`The limit of ${this.config.mqttLimit} commands has been reached!`);
            this.setRestartCount();
            this.rateLimit.mqttDevice[serial].mqttBlock = true;
            return true;
        }
        this.rateLimit.mqttDevice[serial].mqttBlock = false;
        this.setRestartCount();
        return false;
    }

    setRateLimit(req) {
        let block = false;
        if (this.rateLimit.day != this.getWeek()) {
            this.rateLimit.apiCounter = 0;
            this.rateLimit.apiLast = new Date().getTime();
            this.rateLimit.apiTime = new Date().toISOString();
            this.rateLimit.apiRequest = [];
            this.rateLimit.day = this.getWeek();
        }
        ++this.rateLimit.apiCounter;
        if (this.rateLimit.apiCounter > this.config.rateLimitingDay) {
            this.log.error(`The rate limit has been reached!`);
            block = true;
        }
        const val = {
            count: this.rateLimit.apiCounter,
            request: req,
            time: new Date().toISOString(),
        };
        // @ts-expect-error no error
        this.rateLimit.apiRequest.push(val);
        this.setRestartCount();
        return block;
    }

    async setRestartCount() {
        await this.setState("rateLimit", { val: JSON.stringify(this.rateLimit), ack: true });
    }

    async setSessionValue() {
        this.session.next = new Date().getTime() + parseInt(this.session.expires_in) * 1000;
        await this.setState("session", { val: this.encrypt(JSON.stringify(this.session)), ack: true });
    }

    async setDeleteSession() {
        this.session.next = new Date().getTime() + parseInt(this.session.expires_in) * 1000;
        await this.setState("session", { val: "", ack: true });
    }

    setRefreshTokenInterval() {
        this.log.debug(`Start refreshTokenInterval!`);
        this.refreshTokenInterval && this.clearInterval(this.refreshTokenInterval);
        this.refreshTokenInterval = null;
        if (!this.session || this.session.expires_in == null) {
            this.setState("info.connection", false, true);
            this.log.error(`No session found!`);
            return;
        }
        if (this.session.expires_in < 3600) {
            this.session.expires_in = 3600;
        }
        this.refreshTokenInterval = this.setInterval(
            async () => {
                await this.refreshToken(true);
            },
            (this.session.expires_in - 200) * 1000,
        );
    }

    setSession() {
        if (typeof this.config.password === "string" && this.config.password != "") {
            this.extendObject("session", {
                native: {
                    user: this.config.mail,
                    pw: this.encrypt(this.config.password),
                    server: this.config.server,
                },
            });
        }
    }

    async sessionCheck() {
        const obj = await this.getObjectAsync("session");
        if (obj) {
            const check_key = await this.getStateAsync("session");
            if (
                check_key != null &&
                check_key.val != null &&
                check_key.val.toString().indexOf("aes-192-cbc") !== -1 &&
                typeof check_key.val === "string" &&
                check_key.val != ""
            ) {
                check_key.val = this.decrypt(check_key.val);
                const actual = new Date().getTime();
                if (typeof check_key.val === "string") {
                    this.log.debug(`Old session ${check_key.val}`);
                    const val = JSON.parse(check_key.val);
                    if (val && val.next > actual) {
                        this.log.debug(`Use old session!`);
                        this.session = val;
                        return val.next - actual;
                    } else if (val && val.refresh_token) {
                        this.log.debug(`Use old session for refresh token!`);
                        this.session = val;
                        return 1;
                    }
                }
                return 0;
            }
            return 0;
        }
        await this.setState("session", { val: "", ack: true });
        return 0;
    }

    async checkDeviceObjectTree() {
        try {
            this.log.info(`Start check devices object!`);
            const devices = await this.getDevicesAsync();
            for (const element of devices) {
                const id = element["_id"].split(".").pop();
                if (this.modules[id]) {
                    this.log.debug(`Found device ${element["_id"]}`);
                } else {
                    this.log.warn(
                        `Serial number ${id} was not found. Please delete the object tree ${element["_id"]}.`,
                    );
                    //await this.delObjectAsync(`${id}`, { recursive: true });
                }
            }
        } catch (e) {
            this.log.error(`checkDeviceFolder: ${e}`);
        }
    }

    async getDeviceList(check) {
        if (this.isBlocked()) {
            return;
        }
        if (
            this.setRateLimit(
                `https://${this.clouds[this.config.server].url}/api/v2/product-items?status=1&gps_status=1`,
            )
        ) {
            return;
        }
        // @ts-expect-error No Error
        await this.requestClient({
            method: "get",
            url: `https://${this.clouds[this.config.server].url}/api/v2/product-items?status=1&gps_status=1`,
            headers: {
                accept: "application/json",
                "content-type": "application/json",
                authorization: `Bearer ${this.session.access_token}`,
            },
        })
            .then(async res => {
                this.log.debug(JSON.stringify(res.data));
                this.log.info(`Found ${res.data.length} devices`);
                const err_notify = [];
                const status_notify = [];
                for (const device of res.data) {
                    const index = this.deviceArray.findIndex(index => index.serial_number === device.serial_number);
                    if (!this.rainCounterInterval[device.serial_number]) {
                        this.rainCounterInterval[device.serial_number] = {};
                        this.rainCounterInterval[device.serial_number]["interval"] = null;
                        this.rainCounterInterval[device.serial_number]["count"] = 0;
                        this.rainCounterInterval[device.serial_number]["last"] = 0;
                    }
                    const id = device.serial_number;
                    this.deviceProtocol[id] = device.protocol != null ? device.protocol : 0;
                    this.deviceType[id] = "wire";
                    if (device.capabilities != null && device.capabilities.includes("vision")) {
                        if (device.capabilities.includes("rtk")) {
                            this.deviceType[id] = "cloud";
                            this.deviceProtocol[id] = 1;
                        } else {
                            this.deviceType[id] = "vision";
                        }
                    } else if (device.capabilities != null && device.capabilities.includes("maps")) {
                        this.deviceType[id] = "rtk";
                        this.deviceProtocol[id] = 1;
                    }
                    this.log.debug(`DeviceType: ${this.deviceType[id]}`);
                    this.vision[device.uuid] =
                        this.vision[device.uuid] != null ? this.vision[device.uuid] : device.serial_number;
                    if (!this.modules[device.serial_number]) {
                        this.modules[device.serial_number] = {};
                        this.modules[device.serial_number]["edgeCut"] = false;
                    }
                    const name = device.name;
                    if (!check) {
                        this.log.info(`Found device ${name} with id ${id}`);
                        await this.cleanOldVersion(id);
                    }
                    if (index == -1) {
                        await this.createDevices(device, this.md5_user(device.serial_number), error_states);
                    }
                    this.lastRequest[device.serial_number] =
                        this.lastRequest[device.serial_number] != null ? this.lastRequest[device.serial_number] : false;
                    this.poll_check_time[device.serial_number] =
                        this.poll_check_time[device.serial_number] != null
                            ? this.poll_check_time[device.serial_number]
                            : 0;
                    this.new_device[device.serial_number] = true;
                    if (index == -1) {
                        const fw_id = await this.apiRequest(`product-items/${id}/firmware-upgrade`, false);
                        this.log.debug(`fw_id: ${JSON.stringify(fw_id)}`);
                        await this.createAdditionalDeviceStates(device, fw_id);
                        this.deviceArray.push(device);
                    }
                    if (
                        device &&
                        device.last_status &&
                        device.last_status.payload &&
                        device.last_status.payload.dat &&
                        device.last_status.payload.dat.ls != null &&
                        device.last_status.payload.dat.le != null
                    ) {
                        this.laststatus[id] =
                            this.laststatus[id] != null ? this.laststatus[id] : device.last_status.payload.dat.ls;
                        this.lasterror[id] =
                            this.lasterror[id] != null ? this.lasterror[id] : device.last_status.payload.dat.le;
                        this.loadActivity[id] = this.loadActivity[id] != null ? this.loadActivity[id] : false;
                    }
                    if (
                        !device.online &&
                        this.modules[device.serial_number] &&
                        this.modules[device.serial_number]["notify"] &&
                        this.modules[device.serial_number]["notify_excluded"] != null &&
                        !this.modules[device.serial_number]["notify_excluded"].includes(
                            device.last_status.payload.dat.le,
                        )
                    ) {
                        status_notify.push(device.serial_number);
                    }
                    try {
                        if (!device || !device.last_status || !device.last_status.payload) {
                            this.log.debug("No last_status found");
                            delete device.last_status;
                            this.log.debug("Delete last_status");
                        } else {
                            if (
                                device.last_status.payload &&
                                device.last_status.payload.dat &&
                                device.last_status.payload.dat.le > 0 &&
                                this.modules[device.serial_number] &&
                                this.modules[device.serial_number]["notify"] &&
                                this.modules[device.serial_number]["notify_excluded"] != null &&
                                !this.modules[device.serial_number]["notify_excluded"].includes(
                                    device.last_status.payload.dat.le,
                                )
                            ) {
                                const messages = error_states[device.last_status.payload.dat.le]
                                    ? ` ${error_states[device.last_status.payload.dat.le]}`
                                    : ` ${device.last_status.payload.dat.le}`;
                                err_notify.push(`${device.serial_number}${messages}`);
                            }
                        }
                    } catch (e) {
                        this.log.debug(`Delete last_status: ${e}`);
                    }
                    if (index == -1) {
                        await this.createActivityLogStates(device, true);
                        await this.createProductStates(device);
                    }
                    await this.setStates(device);
                    const new_data = await this.cleanupRaw(device);
                    if (new_data.last_status && new_data.last_status.timestamp != null) {
                        delete new_data.last_status.timestamp;
                    }
                    this.last_update_connection(device.serial_number, 1);
                    await this.createParentChannels(`${device.serial_number}.rawMqtt`, new_data);
                    this.json2iob.parse(`${device.serial_number}.rawMqtt`, new_data, {
                        forceIndex: true,
                        preferedArrayName: "",
                        channelName: "All raw data of the mower",
                    });
                }
                if (this.config.notification) {
                    if (err_notify.length > 0) {
                        await this.registerEventNotification(err_notify, "mowerError", true);
                    }
                    if (status_notify.length > 0) {
                        this.registerEventNotification(status_notify, "mowerStatus", true);
                    }
                }
            })
            .catch(error => {
                this.log.error(error);
                this.setDeleteSession();
                if (error.response) {
                    if (error.response.status === 429) {
                        this.log.info("The maximum number of requests has been reached!");
                        this.blocking.block = true;
                        this.blocking.start = new Date().getTime();
                        this.blocking.time = new Date().toISOString();
                        if (error.response.headers) {
                            this.log.error(`Device Header: ${JSON.stringify(error.response.headers)}`);
                            if (error.response.headers.ma) {
                                this.log.error(`Device ma: ${this.convertRetryAfter(error.response.headers.ma)}`);
                            }
                            if (error.response.headers["retry-after"]) {
                                this.log.error(
                                    `Device retry-after: ${this.convertRetryAfter(error.response.headers["retry-after"])}`,
                                );
                                this.blocking["retry-after"] = error.response.headers["retry-after"];
                            }
                        }
                    }
                    this.log.error(JSON.stringify(error.response.data));
                }
                this.setLoginErrorData(error);
            });
    }

    md5_user(sn) {
        const md5_hash = crypto.createHash("md5").update(sn).digest("hex");
        return access_json.includes(md5_hash);
    }

    async createProductStates(mower) {
        if (mower && mower.serial_number) {
            const products = await this.apiRequest("products", true);
            this.log.debug(JSON.stringify(products));
            const productID = mower && mower.product_id ? mower.product_id : 0;
            if (products && products[0] && products[0].id) {
                for (const sl of products) {
                    if (sl && sl.id && sl.id === productID) {
                        this.log.info(`Create product folder and states for ${sl.code}`);
                        await this.createParentChannels(`${mower.serial_number}.product`, sl);
                        this.json2iob.parse(`${mower.serial_number}.product`, sl, {
                            write: false,
                            forceIndex: true,
                            channelName: "Mower product and board Info",
                            autoCast: true,
                        });
                        break;
                    }
                }
            }
        }
    }

    async createActivityLogStates(mower, firstStart) {
        // TODO Check last start rain counter
        if (mower && mower.serial_number) {
            //first start while get devices
            if (firstStart) {
                this.log.info("Create folder activityLog and set states.");
                await this.createActivity(mower);
            }
            const activity_log = await this.apiRequest(`product-items/${mower.serial_number}/activity-log`, false);
            if (activity_log && Object.keys(activity_log).length > 0 && activity_log[0] && activity_log[0]._id) {
                await this.setState(`${mower.serial_number}.activityLog.payload`, {
                    val: JSON.stringify(activity_log),
                    ack: true,
                });
                await this.setState(`${mower.serial_number}.activityLog.last_update`, {
                    val: Date.now(),
                    ack: true,
                });
            }
            return;
        }
        for (const device of this.deviceArray) {
            //check if setState set loadActivity on true because of changed lasterror or laststatus
            if (
                device &&
                device.serial_number &&
                this.loadActivity[device.serial_number] != null &&
                this.loadActivity[device.serial_number]
            ) {
                this.log.debug("START UPDATE CHANGE");
                await this.sleep(10000); //Wait 10s because it takes some time for the last log item available at the API endpoint
                const activity_log = await this.apiRequest(`product-items/${device.serial_number}/activity-log`, false);
                if (activity_log && Object.keys(activity_log).length > 0 && activity_log[0] && activity_log[0]._id) {
                    this.log.debug("UPDATE CHANGE");
                    await this.setState(`${device.serial_number}.activityLog.payload`, {
                        val: JSON.stringify(activity_log),
                        ack: true,
                    });
                    await this.setState(`${device.serial_number}.activityLog.last_update`, {
                        val: Date.now(),
                        ack: true,
                    });
                }
                this.loadActivity[device.serial_number] = false;
            } else {
                this.loadActivity[device.serial_number] = false;
            }
        }
    }

    async checkRainStatus() {
        for (const mower of this.deviceArray) {
            if (mower && mower.serial_number) {
                if (
                    this.rainCounterInterval[mower.serial_number] &&
                    this.rainCounterInterval[mower.serial_number]["interval"] &&
                    this.deviceType[mower.serial_number] === "wire"
                ) {
                    const status = await this.getStateAsync(`${mower.serial_number}.mower.online`);
                    if (!status || status.val == null || !status.val) {
                        this.stopRainCounter(mower.serial_number);
                        this.setRainCounter(mower.serial_number, 0);
                        continue;
                    }
                    const now = new Date();
                    const date = new Date(status.ts);
                    const diff = now.getTime() - date.getTime();
                    const diff_hour = Math.ceil(diff / (1000 * 60 * 60));
                    if (diff_hour > 12) {
                        this.stopRainCounter(mower.serial_number);
                        this.setRainCounter(mower.serial_number, 0);
                        continue;
                    }
                    const waitRain = await this.getStateAsync(`${mower.serial_number}.mower.waitRainCountdown`);
                    const waitSensor = await this.getStateAsync(`${mower.serial_number}.mower.waitRainSensor`);
                    if (
                        !waitRain ||
                        waitRain.val == null ||
                        !waitSensor ||
                        waitSensor.val == null ||
                        waitSensor.val == 1
                    ) {
                        this.stopRainCounter(mower.serial_number);
                        this.setRainCounter(mower.serial_number, 0);
                        continue;
                    }
                }
            }
        }
    }

    /**
     * @param {object} mower
     * @param {boolean} first
     */
    async evaluateRTKZone(mower, first) {
        const zone_available = this.modules[mower.serial_number]["rtk_zone"];
        const zone_state_available = this.modules[mower.serial_number]["rtk_zone_state"];
        let count_zone = 0;
        let zone_count = 0;
        let count_state = 4;
        let h = false;
        let pw = false;
        let ob = false;
        let sh = false;
        let lapping = false;
        if (
            mower.last_status &&
            mower.last_status.payload &&
            mower.last_status.payload.cfg &&
            mower.last_status.payload.cfg.rtk &&
            mower.last_status.payload.cfg.rtk.zs != null &&
            mower.last_status.payload.cfg.rtk.zs.length > 0
        ) {
            zone_count = mower.last_status.payload.cfg.rtk.zs.length;
            if (
                mower.last_status.payload.cfg.rtk.zs[0].cfg.modules &&
                mower.last_status.payload.cfg.rtk.zs[0].cfg.modules.EA
            ) {
                if (mower.last_status.payload.cfg.rtk.zs[0].cfg.modules.EA.h != null) {
                    h = true;
                    ++count_state;
                }
                if (mower.last_status.payload.cfg.rtk.zs[0].cfg.modules.EA.sh != null) {
                    sh = true;
                    ++count_state;
                }
            }
            if (
                mower.last_status.payload.cfg.rtk.zs[0].cfg.cut &&
                mower.last_status.payload.cfg.rtk.zs[0].cfg.cut.co != null
            ) {
                lapping = true;
                ++count_state;
            }
            if (
                mower.last_status.payload.cfg.rtk.zs[0].cfg.cut &&
                mower.last_status.payload.cfg.rtk.zs[0].cfg.cut.pw != null
            ) {
                pw = true;
            }
            if (
                mower.last_status.payload.cfg.rtk.zs[0].cfg.cut &&
                mower.last_status.payload.cfg.rtk.zs[0].cfg.cut.ob != null
            ) {
                ob = true;
            }
        }
        if (zone_available != zone_count || count_state != zone_state_available || first) {
            if (first) {
                this.log.info(`Found RTK Zones, Create Zones State`);
            }
            const zone_count = mower.last_status.payload.cfg.rtk.zs.length;
            if (zone_available < zone_count || count_state != zone_state_available || first) {
                this.log.debug(`Smaller: Counter RTK Zone ${zone_count} - ${zone_available}`);
                this.log.debug(`Smaller: Counter RTK Zone States ${count_state} - ${zone_state_available}`);
                this.modules[mower.serial_number]["rtk_zone"] = zone_count;
                this.modules[mower.serial_number]["rtk_zone_state"] = count_state;
                for (let a = 0; a <= zone_count - 1; a++) {
                    const state_value = JSON.parse(
                        JSON.stringify(objects.zones[0]).replace(/%s/gi, count_zone.toString()),
                    );
                    await this.createDataPoint(
                        `${mower.serial_number}.${objects.rtk_channel[0]._id}.${state_value._id}${a}`,
                        state_value.common,
                        state_value.type,
                        state_value.native,
                    );
                    for (const o of objects.rtk_zones) {
                        await this.createDataPoint(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.${o._id}`,
                            o.common,
                            o.type,
                            o.native,
                        );
                    }
                    if (this.deviceType[mower.serial_number] === "cloud" && pw) {
                        objects.rtk_zones_pw[0].common.write = false;
                        await this.createDataPoint(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.${objects.rtk_zones_pw[0]._id}`,
                            objects.rtk_zones_pw[0].common,
                            objects.rtk_zones_pw[0].type,
                            objects.rtk_zones_pw[0].native,
                        );
                    }
                    if (this.deviceType[mower.serial_number] === "cloud" && ob) {
                        objects.rtk_zones_ob[0].common.write = false;
                        await this.createDataPoint(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.${objects.rtk_zones_ob[0]._id}`,
                            objects.rtk_zones_ob[0].common,
                            objects.rtk_zones_ob[0].type,
                            objects.rtk_zones_ob[0].native,
                        );
                    }
                    if (h) {
                        await this.createDataPoint(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.${objects.rtk_zones_ea[0]._id}`,
                            objects.rtk_zones_ea[0].common,
                            objects.rtk_zones_ea[0].type,
                            objects.rtk_zones_ea[0].native,
                        );
                    }
                    if (sh) {
                        await this.createDataPoint(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.${objects.rtk_zones_sh[0]._id}`,
                            objects.rtk_zones_sh[0].common,
                            objects.rtk_zones_sh[0].type,
                            objects.rtk_zones_sh[0].native,
                        );
                    }
                    if (lapping) {
                        await this.createDataPoint(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.${objects.rtk_overlapping[0]._id}`,
                            objects.rtk_overlapping[0].common,
                            objects.rtk_overlapping[0].type,
                            objects.rtk_overlapping[0].native,
                        );
                    }
                    ++count_zone;
                }
            } else if (zone_available > zone_count) {
                this.log.debug(`Counter RTK Zone ${zone_count} - ${zone_available}`);
                this.log.debug(`Counter RTK Zone States ${count_state} - ${zone_state_available}`);
                this.modules[mower.serial_number]["rtk_zone"] = zone_count;
                this.modules[mower.serial_number]["rtk_zone_state"] = count_state;
                for (let a = zone_count; a <= zone_available - 1; a++) {
                    this.log.debug(`Delete Zone: ${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}`);
                    await this.delObjectAsync(`${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}`, {
                        recursive: true,
                    });
                }
            }
        }
        if (zone_count > 0) {
            for (let a = 0; a <= zone_count - 1; a++) {
                if (mower.last_status.payload.cfg.rtk.zs[a] != null) {
                    if (mower.last_status.payload.cfg.rtk.zs[a].id != null) {
                        await this.setState(`${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.zones_id`, {
                            val: mower.last_status.payload.cfg.rtk.zs[a].id,
                            ack: true,
                        });
                    }
                    if (
                        mower.last_status.payload.cfg.rtk.zs[a].cfg != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.sc != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.sc.freq != null
                    ) {
                        await this.setState(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.zones_frequency`,
                            {
                                val: mower.last_status.payload.cfg.rtk.zs[a].cfg.sc.freq,
                                ack: true,
                            },
                        );
                    }
                    if (
                        mower.last_status.payload.cfg.rtk.zs[a].cfg != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.cut != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.cut.t != null
                    ) {
                        await this.setState(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.zones_cutting`,
                            {
                                val: mower.last_status.payload.cfg.rtk.zs[a].cfg.cut.t,
                                ack: true,
                            },
                        );
                    }
                    if (
                        mower.last_status.payload.cfg.rtk.zs[a].cfg != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.cut != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.cut.d != null
                    ) {
                        await this.setState(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.zones_direction`,
                            {
                                val: mower.last_status.payload.cfg.rtk.zs[a].cfg.cut.d,
                                ack: true,
                            },
                        );
                    }
                    if (
                        h &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.modules != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.modules.EA != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.modules.EA.h != null
                    ) {
                        await this.setState(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.zones_height`,
                            {
                                val: mower.last_status.payload.cfg.rtk.zs[a].cfg.modules.EA.h,
                                ack: true,
                            },
                        );
                    }
                    if (
                        ob &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.cut != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.cut.ob != null
                    ) {
                        await this.setState(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.zones_cutOverBorder`,
                            {
                                val: mower.last_status.payload.cfg.rtk.zs[a].cfg.cut.ob,
                                ack: true,
                            },
                        );
                    }
                    if (
                        pw &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.cut != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.cut.pw != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.cut.pw > 0
                    ) {
                        await this.setState(`${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.zones_pw`, {
                            val: mower.last_status.payload.cfg.rtk.zs[a].cfg.cut.pw,
                            ack: true,
                        });
                    }
                    if (
                        sh &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.modules != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.modules.EA != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.modules.EA.sh != null
                    ) {
                        await this.setState(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.zones_height_fairway`,
                            {
                                val: mower.last_status.payload.cfg.rtk.zs[a].cfg.modules.EA.sh,
                                ack: true,
                            },
                        );
                    }
                    if (
                        lapping &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.cut != null &&
                        mower.last_status.payload.cfg.rtk.zs[a].cfg.cut.co != null
                    ) {
                        await this.setState(
                            `${mower.serial_number}.${objects.rtk_channel[0]._id}.zone_${a}.zones_overlapping`,
                            {
                                val: mower.last_status.payload.cfg.rtk.zs[a].cfg.cut.co,
                                ack: true,
                            },
                        );
                    }
                }
            }
        }
    }

    /**
     * @param {object} mower
     * @param {boolean} first
     */
    async evaluateVisionMultiZone(mower, first) {
        const all_zones = await this.getObjectListAsync({
            startkey: `${this.namespace}.${mower.serial_number}.multiZones.zones.`,
            endkey: `${this.namespace}.${mower.serial_number}.multiZones.zones.\u9999`,
        });
        const all_passages = await this.getObjectListAsync({
            startkey: `${this.namespace}.${mower.serial_number}.multiZones.passages.`,
            endkey: `${this.namespace}.${mower.serial_number}.multiZones.passages.\u9999`,
        });
        const count_zone_obj = all_zones.rows.length / 5;
        const count_passage_obj = all_passages.rows.length / 5;
        this.log.debug(`Count Zone: ${count_zone_obj} - Count Passage: ${count_passage_obj}`);
        this.modules[mower.serial_number]["mz"] = mower.last_status.payload.cfg.mz;
        const count_zone_current = mower.last_status.payload.cfg.mz.s.length;
        const count_passages_current = mower.last_status.payload.cfg.mz.p.length;
        this.log.debug(`Count Receive Zone: ${count_zone_current} - Count Receive Passage: ${count_passages_current}`);
        let count_zone = 0;
        if (
            mower.last_status &&
            mower.last_status.payload &&
            mower.last_status.payload.cfg &&
            mower.last_status.payload.cfg.mz &&
            mower.last_status.payload.cfg.mz.s != null &&
            mower.last_status.payload.cfg.mz.s.length > 0 &&
            count_zone_current != count_zone_obj
        ) {
            if (first) {
                this.log.info(`Found Zone, Create Zones State`);
            }
            count_zone = 1;
            for (let a = 0; a <= mower.last_status.payload.cfg.mz.s.length - 1; a++) {
                const state_value = JSON.parse(JSON.stringify(objects.zones[0]).replace(/%s/gi, count_zone.toString()));
                await this.createDataPoint(
                    `${mower.serial_number}.multiZones.zones.${state_value._id}${a}`,
                    state_value.common,
                    state_value.type,
                    state_value.native,
                );
                for (const o of objects.zones_states) {
                    await this.createDataPoint(
                        `${mower.serial_number}.multiZones.zones.zone_${a}.${o._id}`,
                        o.common,
                        o.type,
                        o.native,
                    );
                }
                ++count_zone;
            }
        } else {
            if (first && count_zone_obj === 0) {
                this.log.info(`No zones found`);
            }
        }
        if (count_zone_obj > count_zone_current) {
            for (let a = count_zone_current; a <= count_zone_obj - 1; a++) {
                this.log.debug(`Delete Zone: ${mower.serial_number}.multiZones.zones.zone_${a}`);
                await this.delObjectAsync(`${mower.serial_number}.multiZones.zones.zone_${a}`, {
                    recursive: true,
                });
            }
        }
        if (
            mower.last_status &&
            mower.last_status.payload &&
            mower.last_status.payload.cfg &&
            mower.last_status.payload.cfg.mz &&
            mower.last_status.payload.cfg.mz.p != null &&
            mower.last_status.payload.cfg.mz.p.length > 0 &&
            count_passages_current != count_passage_obj
        ) {
            if (first) {
                this.log.info(`Found Passages, Create Passages State`);
            }
            count_zone = 1;
            for (let a = 0; a <= mower.last_status.payload.cfg.mz.p.length - 1; a++) {
                const state_value = JSON.parse(
                    JSON.stringify(objects.passage[0]).replace(/%s/gi, count_zone.toString()),
                );
                await this.createDataPoint(
                    `${mower.serial_number}.multiZones.passages.${state_value._id}${`0${a}`.slice(-2)}`,
                    state_value.common,
                    state_value.type,
                    state_value.native,
                );
                for (const o of objects.passage_states) {
                    await this.createDataPoint(
                        `${mower.serial_number}.multiZones.passages.passage_${`0${a}`.slice(-2)}.${o._id}`,
                        o.common,
                        o.type,
                        o.native,
                    );
                }
                ++count_zone;
            }
        } else {
            if (first && count_passage_obj === 0) {
                this.log.info(`No Passages found`);
            }
        }
        if (count_passage_obj > count_passages_current) {
            for (let a = count_passages_current; a <= count_passage_obj - 1; a++) {
                this.log.debug(
                    `Delete Passage: ${mower.serial_number}.multiZones.passages.passage_${`0${a}`.slice(-2)}`,
                );
                await this.delObjectAsync(`${mower.serial_number}.multiZones.passages.passage_${`0${a}`.slice(-2)}`, {
                    recursive: true,
                });
            }
        }
        if (!first) {
            this.log.debug(`Write multi zone: ${JSON.stringify(mower.last_status.payload.cfg.mz)}`);
            if (count_zone_current > 0) {
                for (let a = 0; a <= count_zone_current - 1; a++) {
                    await this.setState(`${mower.serial_number}.multiZones.zones.zone_${a}.zone_id`, {
                        val: mower.last_status.payload.cfg.mz.s[a].id,
                        ack: true,
                    });
                    await this.setState(`${mower.serial_number}.multiZones.zones.zone_${a}.chargingStation`, {
                        val: mower.last_status.payload.cfg.mz.s[a].c,
                        ack: true,
                    });
                    await this.setState(`${mower.serial_number}.multiZones.zones.zone_${a}.borderDistance`, {
                        val: mower.last_status.payload.cfg.mz.s[a].cfg.cut.bd,
                        ack: true,
                    });
                    await this.setState(`${mower.serial_number}.multiZones.zones.zone_${a}.cutOverBorder`, {
                        val: mower.last_status.payload.cfg.mz.s[a].cfg.cut.ob,
                        ack: true,
                    });
                }
            }
            if (count_passages_current > 0) {
                for (let a = 0; a <= count_passages_current - 1; a++) {
                    const slot = `0${a}`.slice(-2);
                    await this.setState(`${mower.serial_number}.multiZones.passages.passage_${slot}.zoneIdFrom`, {
                        val: mower.last_status.payload.cfg.mz.p[a].z1,
                        ack: true,
                    });
                    await this.setState(`${mower.serial_number}.multiZones.passages.passage_${slot}.zoneIdTo`, {
                        val: mower.last_status.payload.cfg.mz.p[a].z2,
                        ack: true,
                    });
                    await this.setState(`${mower.serial_number}.multiZones.passages.passage_${slot}.tagIdFrom`, {
                        val: mower.last_status.payload.cfg.mz.p[a].t1,
                        ack: true,
                    });
                    await this.setState(`${mower.serial_number}.multiZones.passages.passage_${slot}.tagIdTo`, {
                        val: mower.last_status.payload.cfg.mz.p[a].t2,
                        ack: true,
                    });
                }
            }
        }
    }

    async updateFirmware() {
        for (const mower of this.deviceArray) {
            const fw_json = await this.apiRequest(`product-items/${mower.serial_number}/firmware-upgrade`, false);
            let version = 0;
            let released_at = "";
            let json;
            const is_same_all = await this.getStateAsync(`${mower.serial_number}.mower.firmware_all`);
            if (typeof fw_json === "number") {
                this.log.debug(`Response FW request ${fw_json}`);
                if (is_same_all && is_same_all.val && typeof is_same_all.val === "string") {
                    try {
                        is_same_all.val = JSON.parse(is_same_all.val);
                    } catch {
                        this.log.debug(`Val is empty!`);
                    }
                    if (is_same_all.val && is_same_all.val["product"] && is_same_all.val["product"].released_at) {
                        return;
                    }
                }
            }
            if (fw_json != null && fw_json.product && fw_json.product.version != null) {
                this.log.debug(`Response Firmware ${JSON.stringify(fw_json)}`);
                version = parseFloat(fw_json.product.version);
                released_at = fw_json.product.released_at;
                json = JSON.stringify(fw_json);
            } else {
                const is_set = await this.getStateAsync(`${mower.serial_number}.mower.firmware_available`);
                const is_same = await this.getStateAsync(`${mower.serial_number}.mower.firmware`);
                if (
                    is_same_all &&
                    is_same_all.val != null &&
                    is_set &&
                    is_set.val != null &&
                    typeof is_set.val === "number" &&
                    is_same &&
                    is_same.val != null &&
                    typeof is_same.val === "number"
                ) {
                    if (is_same.val > is_set.val) {
                        this.log.debug("Update firmware was carried out manually...");
                        try {
                            const is_json =
                                typeof is_same_all.val === "string" ? JSON.parse(is_same_all.val) : is_same_all.val;
                            is_json.product.version = is_same.val;
                            version = is_same.val;
                            released_at = is_json.product.released_at;
                            json = JSON.stringify(is_json);
                        } catch (e) {
                            this.log.debug(`Cannot found Firmware JSON - ${e}`);
                            version = parseFloat(mower.firmware_version);
                            released_at = "1970-01-01";
                            json = JSON.stringify({
                                mandatory: false,
                                product: {
                                    uuid: mower.uuid,
                                    version: mower.firmware_version,
                                    released_at: "1970-01-01",
                                    changelog: "Update only when new firmware is available.",
                                },
                            });
                        }
                    } else if (is_same.val == is_set.val) {
                        this.log.debug("Firmware is current...");
                        return;
                    } else {
                        this.log.warn("Error Firmware, please create a issues...");
                        return;
                    }
                } else {
                    this.log.info("No new Firmware found, create dummy states...");
                    version = parseFloat(mower.firmware_version);
                    released_at = "1970-01-01";
                    json = JSON.stringify({
                        mandatory: false,
                        product: {
                            uuid: mower.uuid,
                            version: mower.firmware_version,
                            released_at: "1970-01-01",
                            changelog: "Update only when new firmware is available.",
                        },
                    });
                }
            }
            await this.setState(`${mower.serial_number}.mower.firmware_available`, {
                val: version,
                ack: true,
            });
            await this.setState(`${mower.serial_number}.mower.firmware_available_date`, {
                val: released_at,
                ack: true,
            });
            await this.setState(`${mower.serial_number}.mower.firmware_available_all`, {
                val: json,
                ack: true,
            });
        }
    }

    async updateCloudData() {
        if (this.isBlocked()) {
            return;
        }
        if (
            this.setRateLimit(
                `https://${this.clouds[this.config.server].url}/api/v2/product-items?status=1&gps_status=1`,
            )
        ) {
            return;
        }
        // @ts-expect-error No Error
        await this.requestClient({
            method: "get",
            url: `https://${this.clouds[this.config.server].url}/api/v2/product-items?status=1&gps_status=1`,
            headers: {
                accept: "application/json",
                "content-type": "application/json",
                authorization: `Bearer ${this.session.access_token}`,
            },
        })
            .then(async res => {
                if (!res.data) {
                    return;
                }
                const err_notify = [];
                const status_notify = [];
                for (const device of res.data) {
                    const index = this.deviceArray.findIndex(index => index.serial_number === device.serial_number);
                    this.log.debug(`Index Update: ${index}`);
                    if (index != null && this.deviceArray[index] != null) {
                        this.log.debug(`Update this.deviceArray: ${index}`);
                        this.deviceArray[index] = device;
                    } else if (!index) {
                        this.log.debug(`Found new device ${device.serial_number}. Please restart adapter!!!`);
                        continue;
                    }
                    await this.setStates(device);
                    try {
                        if (!device || !device.last_status || !device.last_status.payload) {
                            this.log.debug("No last_status found");
                            delete device.last_status;
                            this.log.debug("Delete last_status");
                        } else {
                            if (
                                !device.online &&
                                this.modules[device.serial_number] &&
                                this.modules[device.serial_number]["notify"] &&
                                this.modules[device.serial_number]["notify_excluded"] != null &&
                                !this.modules[device.serial_number]["notify_excluded"].includes(
                                    device.last_status.payload.dat.le,
                                )
                            ) {
                                status_notify.push(device.serial_number);
                            }
                            if (
                                device.last_status.payload &&
                                device.last_status.payload.dat &&
                                device.last_status.payload.dat.le > 0 &&
                                this.modules[device.serial_number] &&
                                this.modules[device.serial_number]["notify"] &&
                                this.modules[device.serial_number]["notify_excluded"] != null &&
                                !this.modules[device.serial_number]["notify_excluded"].includes(
                                    device.last_status.payload.dat.le,
                                )
                            ) {
                                const messages = error_states[device.last_status.payload.dat.le]
                                    ? ` ${error_states[device.last_status.payload.dat.le]}`
                                    : ` ${device.last_status.payload.dat.le}`;
                                err_notify.push(`${device.serial_number}${messages}`);
                            }
                        }
                    } catch (e) {
                        this.log.debug(`Delete last_status: ${e}`);
                    }
                    const new_data = await this.cleanupRaw(device);
                    if (new_data.last_status && new_data.last_status.timestamp != null) {
                        delete new_data.last_status.timestamp;
                    }
                    await this.createParentChannels(`${device.serial_number}.rawMqtt`, new_data);
                    this.json2iob.parse(`${device.serial_number}.rawMqtt`, new_data, {
                        forceIndex: true,
                        preferedArrayName: "",
                        channelName: "All raw data of the mower",
                    });
                }
                if (this.config.notification) {
                    if (err_notify.length > 0) {
                        await this.registerEventNotification(err_notify, "mowerError", true);
                    }
                    if (status_notify.length > 0) {
                        this.registerEventNotification(status_notify, "mowerStatus", true);
                    }
                }
            })
            .catch(error => {
                this.log.error(error);
                this.setDeleteSession();
                if (error.response) {
                    if (error.response.status === 429) {
                        this.log.info("The maximum number of requests has been reached!");
                        this.blocking.block = true;
                        this.blocking.start = new Date().getTime();
                        this.blocking.time = new Date().toISOString();
                        if (error.response.headers) {
                            this.log.error(`Cloud Header: ${JSON.stringify(error.response.headers)}`);
                            if (error.response.headers.ma) {
                                this.log.error(`Cloud ma: ${this.convertRetryAfter(error.response.headers.ma)}`);
                            }
                            if (error.response.headers["retry-after"]) {
                                this.log.error(
                                    `Cloud retry-after: ${this.convertRetryAfter(error.response.headers["retry-after"])}`,
                                );
                                this.blocking["retry-after"] = error.response.headers["retry-after"];
                            }
                        }
                    }
                    this.log.error(JSON.stringify(error.response.data));
                }
                this.setLoginErrorData(error);
            });
    }

    async updateDevices() {
        const statusArray = [
            {
                path: "rawMqtt",
                url: `https://${this.clouds[this.config.server].url}/api/v2/product-items/$id/?status=1&gps_status=1`,
                desc: "All raw data of the mower",
            },
        ];
        for (const device of this.deviceArray) {
            const err_notify = [];
            const status_notify = [];
            for (const element of statusArray) {
                const url = element.url.replace("$id", device.serial_number);
                if (this.isBlocked()) {
                    return;
                }
                if (this.setRateLimit(url)) {
                    return;
                }
                // @ts-expect-error No Error
                await this.requestClient({
                    method: "get",
                    url: url,
                    headers: {
                        accept: "application/json",
                        "content-type": "application/json",
                        authorization: `Bearer ${this.session.access_token}`,
                    },
                })
                    .then(async res => {
                        this.log.debug(JSON.stringify(res.data));
                        if (!res.data) {
                            return;
                        }
                        const data = res.data;
                        const forceIndex = true;
                        const preferedArrayName = "";
                        await this.setStates(data);
                        const index = this.deviceArray.findIndex(index => index.serial_number === data.serial_number);
                        this.log.debug(`Index Update: ${index}`);
                        if (index != null && this.deviceArray[index] != null) {
                            this.log.debug(`Update this.deviceArray: ${index}`);
                            this.deviceArray[index] = data;
                        }
                        if (
                            !data.online &&
                            this.modules[data.serial_number] &&
                            this.modules[data.serial_number]["notify"] &&
                            this.modules[data.serial_number]["notify_excluded"] != null &&
                            !this.modules[data.serial_number]["notify_excluded"].includes(
                                data.last_status.payload.dat.le,
                            )
                        ) {
                            status_notify.push(device.serial_number);
                        }
                        try {
                            if (!data || !data.last_status || !data.last_status.payload) {
                                this.log.debug("No last_status found");
                                delete data.last_status;
                                this.log.debug("Delete last_status");
                            } else {
                                if (
                                    data.last_status.payload &&
                                    data.last_status.payload.dat &&
                                    data.last_status.payload.dat.le > 0 &&
                                    this.modules[data.serial_number] &&
                                    this.modules[data.serial_number]["notify"] &&
                                    this.modules[data.serial_number]["notify_excluded"] != null &&
                                    !this.modules[data.serial_number]["notify_excluded"].includes(
                                        data.last_status.payload.dat.le,
                                    )
                                ) {
                                    const messages = error_states[data.last_status.payload.dat.le]
                                        ? ` ${error_states[data.last_status.payload.dat.le]}`
                                        : ` ${data.last_status.payload.dat.le}`;
                                    err_notify.push(`${device.serial_number}${messages}`);
                                }
                            }
                        } catch (e) {
                            this.log.debug(`Delete last_status: ${e}`);
                        }
                        const new_data = await this.cleanupRaw(data);
                        if (new_data.last_status && new_data.last_status.timestamp != null) {
                            delete new_data.last_status.timestamp;
                        }
                        this.last_update_connection(device.serial_number, 1);
                        await this.createParentChannels(`${device.serial_number}.${element.path}`, new_data);
                        this.json2iob.parse(`${device.serial_number}.${element.path}`, new_data, {
                            forceIndex: forceIndex,
                            preferedArrayName: preferedArrayName,
                            channelName: element.desc,
                        });

                        // await this.setObjectNotExistsAsync(element.path + ".json", {
                        //     type: "state",
                        //     common: {
                        //         name: "Raw JSON",
                        //         write: false,
                        //         read: true,
                        //         type: "string",
                        //         role: "json",
                        //     },
                        //     native: {},
                        // });
                        // this.setState(element.path + ".json", JSON.stringify(data), true);
                    })
                    // @ts-ignore
                    .catch(error => {
                        this.setLoginErrorData(error);
                        this.setDeleteSession();
                        if (error.response) {
                            this.log.error(JSON.stringify(error.response.data));
                            if (error.response.status === 429) {
                                this.log.info("The maximum number of requests has been reached!");
                                this.blocking.block = true;
                                this.blocking.start = new Date().getTime();
                                this.blocking.time = new Date().toISOString();
                                if (error.response.headers) {
                                    this.log.error(`Update Header: ${JSON.stringify(error.response.headers)}`);
                                    if (error.response.headers.ma) {
                                        this.log.error(
                                            `Update ma: ${this.convertRetryAfter(error.response.headers.ma)}`,
                                        );
                                    }
                                    if (error.response.headers["retry-after"]) {
                                        this.log.error(
                                            `Update retry-after: ${this.convertRetryAfter(error.response.headers["retry-after"])}`,
                                        );
                                        this.blocking["retry-after"] = error.response.headers["retry-after"];
                                    }
                                }
                            } else if (error.response.status === 401) {
                                error.response && this.log.debug(JSON.stringify(error.response.data));
                                this.log.info(`${element.path} receive 401 error. Refresh Token in 60 seconds`);
                                this.refreshTokenTimeout && this.clearTimeout(this.refreshTokenTimeout);
                                this.refreshTokenTimeout = this.setTimeout(async () => {
                                    await this.refreshToken(true);
                                }, 1000 * 60);
                                return;
                            }
                        }
                        this.log.error(element.url);
                        this.log.error(error);
                    });
            }
            if (this.config.notification) {
                if (err_notify.length > 0) {
                    await this.registerEventNotification(err_notify, "mowerError", true);
                }
                if (status_notify.length > 0) {
                    this.registerEventNotification(status_notify, "mowerStatus", true);
                }
            }
        }
    }

    async refreshToken(first) {
        if (this.isBlocked()) {
            return;
        }
        this.log.debug("Refresh token");
        if (first) {
            this.checkRainStatus();
        }
        if (this.setRateLimit(`${this.clouds[this.config.server].loginUrl}oauth/token?`)) {
            return;
        }
        if (!this.session.refresh_token) {
            this.log.error(`No refresh token found`);
            return;
        }
        // @ts-expect-error No Error
        return await this.requestClient({
            url: `${this.clouds[this.config.server].loginUrl}oauth/token?`,
            method: "post",
            headers: {
                accept: "application/json",
                "content-type": "application/json",
            },
            data: JSON.stringify({
                client_id: this.clouds[this.config.server].clientId,
                scope: "user:profile mower:firmware mower:view mower:pair user:manage mower:update mower:activity_log user:certificate data:products mower:unpair mower:warranty mobile:notifications mower:lawn",
                refresh_token: this.session.refresh_token,
                grant_type: "refresh_token",
            }),
        })
            .then(response => {
                const token = Object.assign({}, response.data);
                if (token) {
                    if (token.refresh_token) {
                        token.refresh_token = "unknown";
                    }
                    if (token.access_token) {
                        token.access_token = "unknown";
                    }
                }
                this.log.debug(JSON.stringify(token));
                this.session = response.data;
                this.setSessionValue();
                if (first) {
                    this.log.debug("Refresh token for MQTT-Connection");
                    this.updateMqttData(true);
                    if (this.mqtt) {
                        this.start_mqtt();
                    } else if (this.mqttC) {
                        this.mqttC.updateCustomAuthHeaders(this.createWebsocketHeader());
                    } else {
                        this.log.warn("mqttC is null on token refresh, restarting MQTT");
                        this.mqtt_restart && this.clearTimeout(this.mqtt_restart); //24h blocking
                        this.start_mqtt();
                    }
                }
                this.setLoginInfoData(this.session.expires_in);
                return true;
            })
            .catch(error => {
                this.log.error(error);
                this.setDeleteSession();
                if (error.response) {
                    if (error.response.status === 429) {
                        this.log.info("The maximum number of requests has been reached!");
                        this.blocking.block = true;
                        this.blocking.start = new Date().getTime();
                        this.blocking.time = new Date().toISOString();
                        if (error.response.headers) {
                            this.log.error(`Token Header: ${JSON.stringify(error.response.headers)}`);
                            if (error.response.headers.ma) {
                                this.log.error(`Token ma: ${this.convertRetryAfter(error.response.headers.ma)}`);
                            }
                            if (error.response.headers["retry-after"]) {
                                this.log.error(
                                    `Token retry-after: ${this.convertRetryAfter(error.response.headers["retry-after"])}`,
                                );
                                this.blocking["retry-after"] = error.response.headers["retry-after"];
                            }
                        }
                    }
                    this.log.error(JSON.stringify(error.response.data));
                }
                this.setLoginErrorData(error);
                return false;
            });
    }

    async createAdditionalDeviceStates(mower, fw_json) {
        if (!mower || !mower.last_status || !mower.last_status.payload) {
            this.log.debug(`No payload found for device ${mower.serial_number}`);
            return;
        }
        const status = mower.last_status.payload;
        if (status && status.cfg && status.cfg.sc && status.cfg.sc.dd) {
            this.log.info("DoubleShedule found, create states...");

            // create States
            let week_count = 0;
            for (const day of this.week) {
                const common = {
                    name: objects.weekname2[week_count],
                };
                ++week_count;
                await this.createDataPoint(`${mower.serial_number}.calendar.${day}2`, common, "channel");
                for (const o of objects.calendar) {
                    if (this.deviceProtocol[mower.serial_number] == 1 && o.common.write != null) {
                        o.common.write = false;
                    }
                    await this.createDataPoint(
                        `${mower.serial_number}.calendar.${day}2.${o._id}`,
                        o.common,
                        o.type,
                        o.native,
                    );
                }
            }
        }
        if (
            (status && status.cfg && status.cfg.sc != null && status.cfg.sc.ots != null) ||
            (status &&
                status.cfg &&
                status.cfg.sc != null &&
                status.cfg.sc.once != null &&
                status.cfg.sc.once.time != null)
        ) {
            this.log.info("OneTimeShedule found, create states...");

            // create States
            for (const o of objects.oneTimeShedule) {
                await this.createDataPoint(`${mower.serial_number}.mower.${o._id}`, o.common, o.type, o.native);
            }
            if (
                status &&
                status.cfg &&
                status.cfg.sc != null &&
                status.cfg.sc.once != null &&
                status.cfg.sc.once.time != null
            ) {
                for (const o of objects.oneTimeSheduleZone) {
                    await this.createDataPoint(`${mower.serial_number}.mower.${o._id}`, o.common, o.type, o.native);
                }
            }
        }
        if (status && status.cfg && status.cfg.sc && status.cfg.sc.distm != null && status.cfg.sc.m != null) {
            this.log.info("PartyModus found, create states...");
            // create States
            for (const o of objects.partyModus) {
                await this.createDataPoint(`${mower.serial_number}.mower.${o._id}`, o.common, o.type, o.native);
            }
        }
        // Vision PartyMode
        if (status && status.cfg && status.cfg.sc && status.cfg.sc.enabled != null) {
            this.log.info("PartyModus found, create states...");
            // create States
            if (this.deviceProtocol[mower.serial_number] == 1) {
                await this.createDataPoint(
                    `${mower.serial_number}.mower.${objects.partyModus[0]._id}`,
                    objects.partyModus[0].common,
                    objects.partyModus[0].type,
                    objects.partyModus[0].native,
                );
                await this.delObjectAsync(`${mower.serial_number}.mower.${objects.partyModus[1]._id}`, {
                    recursive: true,
                });
            } else {
                for (const o of objects.partyModus) {
                    await this.createDataPoint(`${mower.serial_number}.mower.${o._id}`, o.common, o.type, o.native);
                }
            }
        }
        // Vision Paused
        if (status && status.cfg && status.cfg.sc && status.cfg.sc.paused != null) {
            this.log.info("Paused found, create states...");
            // create States
            for (const o of objects.paused) {
                if (this.deviceProtocol[mower.serial_number] == 1 && o.common.write != null) {
                    o.common.write = false;
                }
                await this.createDataPoint(`${mower.serial_number}.mower.${o._id}`, o.common, o.type, o.native);
            }
        }
        if (this.deviceType[mower.serial_number] === "wire") {
            await this.createDataPoint(
                `${mower.serial_number}.calendar.${objects.calJson[0]._id}`,
                objects.calJson[0].common,
                objects.calJson[0].type,
                objects.calJson[0].native,
            );
        }
        await this.createDataPoint(
            `${mower.serial_number}.calendar.${objects.calJson[1]._id}`,
            objects.calJson[1].common,
            objects.calJson[1].type,
            objects.calJson[1].native,
        );
        await this.createDataPoint(
            `${mower.serial_number}.calendar.${objects.calJson[2]._id}`,
            objects.calJson[2].common,
            objects.calJson[2].type,
            objects.calJson[2].native,
        );
        if (status && status.cfg && status.cfg.sc && status.cfg.sc.dd) {
            await this.createDataPoint(
                `${mower.serial_number}.calendar.${objects.calJson[0]._id}2`,
                objects.calJson[0].common,
                objects.calJson[0].type,
                objects.calJson[0].native,
            );
        }

        this.log.debug(JSON.stringify(mower));
        for (const o of objects.firmware_available) {
            await this.createDataPoint(`${mower.serial_number}.mower.${o._id}`, o.common, o.type, o.native);
        }
        let version = 0;
        let released_at = "";
        let json;
        if (fw_json && fw_json.product && fw_json.product.version != null) {
            this.log.info("New Firmware found, create states...");
            version = parseFloat(fw_json.product.version);
            released_at = fw_json.product.released_at;
            json = JSON.stringify(fw_json);
        } else {
            this.log.info("No new Firmware found, check states...");
            const is_set = await this.getStateAsync(`${mower.serial_number}.mower.firmware_available`);
            const is_same = await this.getStateAsync(`${mower.serial_number}.mower.firmware`);
            const is_same_all = await this.getStateAsync(`${mower.serial_number}.mower.firmware_all`);
            if (
                is_same_all &&
                is_same_all.val != null &&
                is_set &&
                is_set.val != null &&
                typeof is_set.val === "number" &&
                is_same &&
                is_same.val != null &&
                typeof is_same.val === "number"
            ) {
                if (is_same.val > is_set.val) {
                    this.log.debug("Update firmware was carried out manually...");
                    try {
                        const is_json = JSON.parse(is_same_all.val.toString());
                        is_json.product.version = is_same.val;
                        version = is_same.val;
                        released_at = is_json.product.released_at;
                        json = JSON.stringify(is_json);
                    } catch (e) {
                        this.log.debug(`Cannot found Firmware JSON - ${e}`);
                        version = parseFloat(mower.firmware_version);
                        released_at = "1970-01-01";
                        json = JSON.stringify({
                            mandatory: false,
                            product: {
                                uuid: mower.uuid,
                                version: mower.firmware_version,
                                released_at: "1970-01-01",
                                changelog: "Update only when new firmware is available.",
                            },
                        });
                    }
                } else if (is_same.val == is_set.val) {
                    this.log.debug("Firmware is current...");
                    return;
                } else {
                    this.log.warn("Error Firmware, please create a issues...");
                    return;
                }
            } else {
                this.log.info("No new Firmware found, create dummy states...");
                version = parseFloat(mower.firmware_version);
                released_at = "1970-01-01";
                json = JSON.stringify({
                    mandatory: false,
                    product: {
                        uuid: mower.uuid,
                        version: mower.firmware_version,
                        released_at: "1970-01-01",
                        changelog: "Update only when new firmware is available.",
                    },
                });
            }
        }
        await this.setState(`${mower.serial_number}.mower.firmware_available`, {
            val: version,
            ack: true,
        });
        await this.setState(`${mower.serial_number}.mower.firmware_available_date`, {
            val: released_at,
            ack: true,
        });
        await this.setState(`${mower.serial_number}.mower.firmware_available_all`, {
            val: json,
            ack: true,
        });
        await this.setState(`${mower.serial_number}.mower.firmware_update_start`, {
            val: false,
            ack: true,
        });
        await this.setState(`${mower.serial_number}.mower.firmware_update_start_approved`, {
            val: false,
            ack: true,
        });
    }

    async apiRequest(path, withoutToken, method, data) {
        if (this.isBlocked()) {
            return;
        }
        let headers = {
            accept: "application/json",
            "content-type": "application/json",
        };
        if (!withoutToken) {
            headers["authorization"] = `Bearer ${this.session.access_token}`;
        }
        if (this.setRateLimit(`https://${this.clouds[this.config.server].url}/api/v2/${path}`)) {
            return;
        }
        // @ts-expect-error No Error
        return await this.requestClient({
            method: method || "get",
            url: `https://${this.clouds[this.config.server].url}/api/v2/${path}`,
            headers: headers,
            data: data || null,
        })
            .then(async res => {
                this.log.debug(path);
                this.log.debug(JSON.stringify(res.data));
                if (method === "PUT") {
                    this.log.info(JSON.stringify(res.data));
                }
                return res.data;
            })
            // @ts-ignore
            .catch(error => {
                if (path.includes("firmware-upgrade")) {
                    this.log.debug("Updating firmware information is currently not possible!");
                    return error.response && error.response.status != null ? error.response.status : error;
                }
                this.log.error(error);
                this.setLoginErrorData(error);
                this.setDeleteSession();
                if (error.response) {
                    this.log.error(JSON.stringify(error.response.data));
                    if (error.response.status === 401) {
                        error.response && this.log.debug(JSON.stringify(error.response.data));
                        this.log.info(`${path} receive 401 error. Refresh Token in 30 seconds`);
                        this.refreshTokenTimeout && this.clearTimeout(this.refreshTokenTimeout);
                        this.refreshTokenTimeout = this.setTimeout(async () => {
                            await this.refreshToken(true);
                        }, 1000 * 30);
                        return;
                    } else if (error.response.status === 429) {
                        this.log.info("The maximum number of requests has been reached!");
                        this.blocking.block = true;
                        this.blocking.start = new Date().getTime();
                        this.blocking.time = new Date().toISOString();
                        if (error.response.headers) {
                            this.log.error(`API Header: ${JSON.stringify(error.response.headers)}`);
                            if (error.response.headers.ma) {
                                this.log.error(`API ma: ${this.convertRetryAfter(error.response.headers.ma)}`);
                            }
                            if (error.response.headers["retry-after"]) {
                                this.log.error(
                                    `API retry-after: ${this.convertRetryAfter(error.response.headers["retry-after"])}`,
                                );
                                this.blocking["retry-after"] = error.response.headers["retry-after"];
                            }
                        }
                    }
                }
            });
    }

    async start_mqtt() {
        if (this.deviceArray.length === 0) {
            this.log.warn("No mower found to start mqtt");
            return;
        }
        if (this.isBlocked()) {
            return;
        }
        try {
            if (this.deviceArray == null || this.deviceArray[0] == null || this.deviceArray[0].mqtt_endpoint == null) {
                this.log.warn(`Cannot read mqtt_endpoint use default`);
                this.userData.mqtt_newendpoint = "iot.eu-west-1.worxlandroid.com";
            } else {
                this.userData.mqtt_newendpoint = this.deviceArray[0].mqtt_endpoint;
            }
            if (this.deviceArray == null || this.deviceArray[0] == null || this.deviceArray[0].user_id == null) {
                this.log.error(`Cannot read user_id!!! Please create a issue!`);
                return;
            }
            this.userData.id = this.deviceArray[0].user_id;
            this.connectMqtt();
        } catch (e) {
            this.log.info(`connectMqtt: ${e}`);
        }
    }

    async awsMqtt() {
        try {
            const uuid = this.randomClientid(8, 64) || generateUuid();
            let iobUUID = uuid;
            if (
                this.iob_uuid &&
                this.iob_uuid.native &&
                this.iob_uuid.native.uuid &&
                typeof this.iob_uuid.native.uuid === "string" &&
                this.iob_uuid.native.uuid.length > 30
            ) {
                this.log.debug(`Use iobroker uuid!`);
                iobUUID = this.iob_uuid.native.uuid;
            }
            if (this.mqtt != null) {
                if (this.isMqttConneted) {
                    this.mqttC && (await this.mqttC.disconnect());
                }
                const accessTokenParts = this.session.access_token.replace(/_/g, "/").replace(/-/g, "+").split(".");
                let config_builder;
                try {
                    config_builder = this.iot.AwsIotMqttConnectionConfigBuilder.new_default_builder();
                } catch (e) {
                    this.log.error(`error builder: ${e}`);
                    return null;
                }
                config_builder.with_clean_session(false);
                config_builder.with_client_id(
                    `${this.clouds[this.config.server].mqttPrefix}/USER/${this.userData.id}/${category}/${iobUUID}`,
                );
                config_builder.with_endpoint(this.userData.mqtt_newendpoint);
                //config_builder.with_port(443);
                //config_builder.with_certificate_authority(helper.AmazonRootCA1);
                //config_builder.with_reconnect_max_sec(128);
                //config_builder.with_reconnect_min_sec(1);
                //config_builder.with_keep_alive_seconds(30);
                config_builder.with_custom_authorizer(
                    `${category}?jwt=${encodeURIComponent(accessTokenParts[0])}.${encodeURIComponent(accessTokenParts[1])}`,
                    "",
                    encodeURIComponent(accessTokenParts[2]),
                    "",
                    category,
                    category,
                ); // Port is default 443
                let config;
                try {
                    config = config_builder.build();
                } catch (e) {
                    this.log.error(`error build: ${e}`);
                    return null;
                }
                let client;
                try {
                    client = new this.mqtt.MqttClient();
                    this.qos = this.mqtt.QoS.AtLeastOnce;
                } catch (e) {
                    this.log.error(`Please update the system! error client: ${e}`);
                    return null;
                }
                try {
                    return client.new_connection(config);
                } catch (e) {
                    this.log.error(`Please update the system! error connection: ${e}`);
                    return null;
                }
            } else {
                const headers = this.createWebsocketHeader();
                let region = "eu-west-1";
                const split_mqtt = this.userData.mqtt_newendpoint.split(".");
                if (split_mqtt.length === 3) {
                    region = split_mqtt[2];
                }
                return new this.iot({
                    clientId: `${this.clouds[this.config.server].mqttPrefix}/USER/${this.userData.id}/iobroker/${iobUUID}`,
                    username: "iobroker",
                    protocol: "wss-custom-auth",
                    host: this.userData.mqtt_newendpoint,
                    region: region,
                    customAuthHeaders: headers,
                    debug: !!this.log.debug,
                    baseReconnectTimeMs: 1000,
                });
            }
        } catch (e) {
            this.log.error(`awsMqtt: ${e}`);
            return null;
        }
    }

    createWebsocketHeader() {
        const accessTokenParts = this.session.access_token.replace(/_/g, "/").replace(/-/g, "+").split(".");
        const headers = {
            "x-amz-customauthorizer-name": "com-worxlandroid-customer",
            "x-amz-customauthorizer-signature": accessTokenParts[2],
            jwt: `${accessTokenParts[0]}.${accessTokenParts[1]}`,
        };
        return headers;
    }

    last_update_connection(id, con) {
        this.setState(`${id}.mower.last_update`, {
            val: Date.now(),
            ack: true,
        });
        this.setState(`${id}.mower.last_update_connection`, {
            val: con,
            ack: true,
        });
    }

    async connectMqtt() {
        try {
            this.mqttC = await this.awsMqtt();
            if (this.mqttC == null) {
                this.log.warn("Error mqtt connection!");
                return;
            }

            this.mqttC.on("message", async (topic, message) => {
                this.isMqttConneted = true;
                let data;
                try {
                    const json = Buffer.from(message);
                    data = JSON.parse(json.toString("utf-8"));
                    this.log.debug(`Mower MQTT: ${JSON.stringify(data)}`);
                    this.log.debug(`topic: ${topic}`);
                } catch {
                    this.log.warn(`Cannot parse mqtt message ${message} for topic ${topic}`);
                    return;
                }
                this.updateMqttData(false);
                this.mqtt_blocking = 0;
                const mower = this.deviceArray.find(
                    val => val && val.mqtt_topics && val.mqtt_topics.command_out === topic,
                );
                const merge = this.deviceArray.findIndex(
                    merge => merge && merge.mqtt_topics && merge.mqtt_topics.command_out === topic,
                );
                if (mower) {
                    this.log.debug(`Worxcloud MQTT get Message for mower ${mower.name} (${mower.serial_number})`);
                    this.last_update_connection(mower.serial_number, 0);
                    try {
                        if (!data.cfg.sn) {
                            data.cfg.sn = mower.serial_number;
                        }
                        if (this.mqtt_response_check[data.cfg.id]) {
                            this.log.debug(`Request ID ${data.cfg.id} has been passed to the mower`);
                            this.lastCommand(this.mqtt_response_check, "response", data.cfg.id);
                            delete this.mqtt_response_check[data.cfg.id];
                        } else if (data.cfg.id > 1) {
                            this.log.debug(`Response ID ${data.cfg.id} from mower`);
                            this.lastCommand(data, "other", "cfg");
                        }
                    } catch (e) {
                        this.log.debug(`this.mqttC.on: ${e}`);
                    }
                    const err_notify = [];
                    try {
                        if (!mower || !mower.last_status || !mower.last_status.payload) {
                            this.log.debug("No last_status found");
                            mower.last_status = {};
                            this.log.debug("Reset last_status");
                        } else {
                            this.log.debug("Set new timestamp");
                            try {
                                if (merge) {
                                    this.deviceArray[merge].last_status.payload = data;
                                }
                            } catch (e) {
                                this.log.info(`Update deviceArray: ${e}`);
                            }
                            mower.last_status.payload = data;
                            mower.last_status.timestamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
                                .toISOString()
                                .replace("T", " ")
                                .replace("Z", "");
                            if (
                                mower.last_status.payload &&
                                mower.last_status.payload.dat &&
                                mower.last_status.payload.dat.le > 0
                            ) {
                                const messages = error_states[mower.last_status.payload.dat.le]
                                    ? ` ${error_states[mower.last_status.payload.dat.le]}`
                                    : ` ${mower.last_status.payload.dat.le}`;
                                err_notify.push(`${mower.serial_number}${messages}`);
                                if (
                                    this.config.notification &&
                                    this.modules[mower.serial_number] &&
                                    this.modules[mower.serial_number]["notify"] &&
                                    this.modules[mower.serial_number]["notify_excluded"] != null &&
                                    !this.modules[mower.serial_number]["notify_excluded"].includes(
                                        mower.last_status.payload.dat.le,
                                    )
                                ) {
                                    this.registerEventNotification(err_notify, "mowerError", false);
                                }
                            }
                        }
                    } catch (e) {
                        this.log.info(`Mqtt Delete last_status: ${e}`);
                    }
                    await this.setStates(mower);
                    const new_mower = await this.cleanupRaw(mower);
                    await this.createParentChannels(`${mower.serial_number}.rawMqtt`, new_mower);
                    this.json2iob.parse(`${mower.serial_number}.rawMqtt`, new_mower, {
                        forceIndex: true,
                        preferedArrayName: "",
                    });
                } else {
                    if (data.cfg.sn && !this.new_device[data.cfg.sn]) {
                        this.log.warn(`Found unknown device with SN ${data.cfg.sn} - Create all objects`);
                        this.new_device[data.cfg.sn] = true;
                        this.getDeviceList(true);
                    }
                    this.log.info(`Worxcloud MQTT could not find mower topic - ${topic} in mowers`);
                    this.log.info(`Mower List : ${JSON.stringify(this.deviceArray)}`);
                }
            });

            this.mqttC.on("connect", async session_present => {
                this.isMqttConneted = true;
                this.setMqttOnline(true);
                this.log.debug(`MQTT connection: ${JSON.stringify(session_present)}`);
                this.log.debug(`MQTT connected to: ${this.userData.mqtt_newendpoint}`);
                this.mqtt_blocking = 0;
                this.mqtt_restart && this.clearTimeout(this.mqtt_restart);
                for (const mower of this.deviceArray) {
                    if (!mower.mqtt_topics) {
                        this.log.warn(`No mqtt topics found for mower ${mower.serial_number}`);
                        continue;
                    }
                    if (this.mqttC == null) {
                        this.log.info(`Connection interrupted!`);
                        return;
                    }
                    await this.mqttC.subscribe(mower.mqtt_topics.command_out, this.qos);
                    this.log.debug(
                        `Mower Endpoint : ${mower.mqtt_endpoint} with user id ${mower.user_id} and mqtt registered ${mower.mqtt_registered} iot_registered ${mower.iot_registered} online ${mower.online} `,
                    );
                    if (this.initConnection) {
                        this.sendPing(mower, false, "", "startPing");
                    }
                }
                if (this.config.updateMqtt) {
                    this.log.info(`Start Update for all devices`);
                    this.updateCloudData();
                }
                this.initConnection = false;
            });

            this.mqttC.on("interrupt", async error => {
                const check_time = Date.now() - this.interruptCheck["count_time"];
                if (check_time > this.interruptCheck["count_max"]) {
                    this.log.debug(`Connection interrupted: ${error}`);
                    this.interruptCheck["count"] = 0;
                    this.log.debug(`Last interrupt ${this.interruptCheck["last"]} ms`);
                    this.interruptCheck["last"] = check_time;
                } else {
                    if (this.interruptCheck["count"] < 10) {
                        ++this.interruptCheck["count"];
                    } else {
                        this.log.warn(
                            `Mqtt Coonnection CLOSED! Please restart Adapter! Connection interrupted: ${error}`,
                        );
                        if (this.mqtt != null) {
                            this.mqttC && (await this.mqttC.disconnect());
                        } else {
                            this.mqttC && this.mqttC.end();
                        }
                    }
                }
                this.isMqttConneted = false;
                this.setMqttOnline(false);
                this.interruptCheck["count_time"] = Date.now();
            });

            this.mqttC.on("resume", async (return_code, session_present) => {
                this.setMqttOnline(false);
                this.log.debug(`Resumed: rc: ${return_code} existing session: ${session_present}`);
                this.log.debug(`MQTT reconnect: ${this.mqtt_blocking}`);
                this.log.debug(`Reconnect since adapter start: ${this.reconnectCounter}`);
                this.isMqttConneted = true;
                this.setMqttOnline(true);
                ++this.reconnectCounter;
                ++this.mqtt_blocking;
                if (this.mqtt_blocking > 15) {
                    this.log.warn(
                        "No Connection to Worx for 1 minute. Please check your internet connection or check in your App if Worx blocked you for 24h. Mqtt connection will restart automatic in 1h",
                    );
                    this.log.info(`Request counter since adapter start: ${this.requestCounter}`);
                    this.log.info(`Reconnects since adapter start: ${this.reconnectCounter}`);
                    this.log.info(`Adapter start date: ${new Date(this.requestCounterStart).toLocaleString()}`);
                    if (this.mqtt) {
                        if (this.isMqttConneted) {
                            this.mqttC && (await this.mqttC.disconnect());
                        }
                    }
                    this.mqttC = null;
                    this.mqtt_restart && this.clearTimeout(this.mqtt_restart);
                    this.mqtt_restart = null;
                    this.mqtt_restart = this.setTimeout(
                        async () => {
                            this.log.info("Restart Mqtt after 1h");
                            this.start_mqtt();
                        },
                        1 * 60 * 1000 * 60,
                    ); // 1 hour
                }
            });

            this.mqttC.on("disconnect", () => {
                this.isMqttConneted = false;
                this.log.debug("Disconnected");
                this.setMqttOnline(false);
            });

            this.mqttC.on("offline", () => {
                this.isMqttConneted = false;
                this.log.debug("Offline");
                this.setMqttOnline(false);
            });

            this.mqttC.on("reconnect", () => {
                this.log.debug("MQTT reconnect");
            });

            this.mqttC.on("error", error => {
                this.isMqttConneted = false;
                this.log.info(`MQTT ERROR: ${error}`);
                this.setMqttOnline(false);
                this.setDeleteSession();
            });
            if (this.mqtt) {
                await this.mqttC.connect();
            }
        } catch (e) {
            this.log.info(`connectMqtt: ${e}`);
            this.setState("info.connection", false, true);
            this.setMqttOnline(false);
            this.mqttC = null;
        }
    }

    setMqttOnline(state) {
        this.setState(`info_mqtt.online`, state, true);
    }

    updateMqttData(newToken) {
        if (this.mqttC != null && !newToken && this.mqtt) {
            const statistic = this.mqttC.getOperationalStatistics();
            if (statistic) {
                this.log.debug(`getQueueStatistics: ${JSON.stringify(statistic)}`);
                this.setState(`info_mqtt.incompleteOperationCount`, {
                    val: statistic.incompleteOperationCount != null ? statistic.incompleteOperationCount : 0,
                    ack: true,
                });
                this.setState(`info_mqtt.incompleteOperationSize`, {
                    val: statistic.incompleteOperationSize != null ? statistic.incompleteOperationSize : 0,
                    ack: true,
                });
                this.setState(`info_mqtt.unackedOperationCount`, {
                    val: statistic.unackedOperationCount != null ? statistic.unackedOperationCount : 0,
                    ack: true,
                });
                this.setState(`info_mqtt.unackedOperationSize`, {
                    val: statistic.unackedOperationSize != null ? statistic.unackedOperationSize : 0,
                    ack: true,
                });
            }
        }

        if (newToken) {
            const current_timestamp = Date.now();
            const next_timestamp = current_timestamp + (this.session.expires_in - 200) * 1000;
            this.setState(`info_mqtt.last_update`, {
                val: current_timestamp,
                ack: true,
            });
            this.setState(`info_mqtt.next_update`, {
                val: next_timestamp,
                ack: true,
            });
        }
    }

    /**
     * @param {string} message JSON stringify example : '{"cmd":3}'
     * @param {string} serial
     * @param {string} command
     */
    async sendMessage(message, serial, command) {
        if (this.isBlocked()) {
            return;
        }
        this.log.debug(`Worxcloud MQTT sendMessage to ${serial} Message: ${message}`);

        if (serial == null) {
            this.log.error("please give a serial number!");
        }

        const mower = this.deviceArray.find(mower => mower.serial_number === serial);

        if (mower) {
            if (this.setMqttCounter(message, serial)) {
                return;
            }
            if (this.mqttC) {
                this.requestCounter++;
                this.log.info(`Request Counter: ${this.requestCounter}`);
                try {
                    this.log.debug(`length:  ${Object.keys(this.mqtt_response_check).length}`);
                    if (Object.keys(this.mqtt_response_check).length > 50) {
                        this.cleanup_json();
                    }
                    const data = await this.sendPing(mower, true, JSON.parse(message));
                    message = JSON.stringify(data);
                    this.mqtt_response_check[data.id] = data;
                    await this.lastCommand(this.mqtt_response_check, "request", data.id, command);
                    this.log.debug(`this.mqtt_response_check:  ${JSON.stringify(this.mqtt_response_check)}`);
                    this.log.debug(`sendData:  ${message}`);
                    if (this.mqtt != null) {
                        if (this.isMqttConneted) {
                            this.mqttC && (await this.mqttC.publish(mower.mqtt_topics.command_in, message, this.qos));
                        }
                    } else {
                        this.mqttC.publish(mower.mqtt_topics.command_in, message, this.qos);
                    }
                } catch (e) {
                    this.log.info(`sendMessage normal:  ${e}`);
                    this.log.debug(`sendData normal:  ${JSON.stringify(message)}`);
                    try {
                        if (this.mqtt != null) {
                            if (this.isMqttConneted) {
                                this.mqttC &&
                                    (await this.mqttC.publish(mower.mqtt_topics.command_in, message, this.qos));
                            }
                        } else {
                            this.mqttC.publish(mower.mqtt_topics.command_in, message, this.qos);
                        }
                    } catch (e) {
                        this.log.warn(`Cannot send message ${message} - ${e}.`);
                        this.mqttC = null;
                        this.setState("info.connection", false, true);
                        this.setMqttOnline(false);
                    }
                }
            } else {
                this.log.warn(`No mqtt connection found!!`);
            }
        } else {
            this.log.error("Try to send a message but could not find the mower");
        }
    }

    cleanup_json() {
        try {
            const delete_time = Date.now() - 24 * 60 * 1000 * 60;
            Object.keys(this.mqtt_response_check).forEach(async key => {
                if (
                    this.mqtt_response_check[key].request &&
                    this.mqtt_response_check[key].request > 0 &&
                    this.mqtt_response_check[key].request < delete_time
                ) {
                    delete this.mqtt_response_check[key];
                } else if (
                    this.mqtt_response_check[key].response &&
                    this.mqtt_response_check[key].response > 0 &&
                    this.mqtt_response_check[key].response < delete_time
                ) {
                    delete this.mqtt_response_check[key];
                }
            });
        } catch (e) {
            this.log.debug(`cleanup_json - ${e}`);
        }
    }

    /**
     * @param {object} data
     * @param {string} sent
     * @param {string} dataid
     * @param {string} [command=""]
     */
    async lastCommand(data, sent, dataid, command) {
        try {
            const data_json = data;
            const ids = dataid;
            const send = sent;
            let sn = "";
            if (data_json[ids]["sn"]) {
                sn = data_json[ids]["sn"];
            } else if (data_json[ids]["uuid"]) {
                sn = this.vision[data_json[ids]["uuid"]];
            } else {
                this.log.debug("No found sn!");
                return;
            }
            this.log.debug(`lastCommand_start:  ${JSON.stringify(data)}`);
            const lastcommand = await this.getStateAsync(`${sn}.mower.last_command`);
            let new_merge = [];
            if (lastcommand != null && lastcommand.val != null) {
                try {
                    new_merge = JSON.parse(lastcommand.val.toString());
                } catch (e) {
                    this.log.debug(`DP last_command is not a string json - ${e}`);
                }
            }
            if (send === "other") {
                data_json[ids]["request"] = 0;
                data_json[ids]["response"] = Date.now();
                data_json[ids]["action"] = "APP";
                data_json[ids]["user"] = "APP";
                new_merge.push(data_json[ids]);
            } else if (send === "request") {
                data_json[ids][send] = Date.now();
                data_json[ids]["response"] = 0;
                data_json[ids]["action"] = command;
                data_json[ids]["user"] = "iobroker";
                new_merge.push(data_json[ids]);
            } else {
                const merge = new_merge.findIndex(request => request.id === ids);
                if (merge && new_merge[merge] && new_merge[merge][send] != null) {
                    new_merge[merge][send] = Date.now();
                } else if (send === "response" && parseInt(ids) != 0) {
                    if (!data_json[ids] || data_json[ids]["request"] == null) {
                        data_json[ids] = {};
                    }
                    data_json[ids]["request"] = 0;
                    data_json[ids]["response"] = Date.now();
                    data_json[ids]["action"] = "Unknown";
                    data_json[ids]["user"] = "Unknown";
                } else {
                    this.log.debug(`UNDEFINED:  ${JSON.stringify(data_json)}`);
                    this.log.debug(`UNDEFINED_id:  ${ids}`);
                    this.log.debug(`UNDEFINED_sent:  ${send}`);
                    return;
                }
            }
            if (new_merge.length > max_request) {
                new_merge.shift();
            }
            await this.setState(`${sn}.mower.last_command`, {
                val: JSON.stringify(new_merge),
                ack: true,
            });
        } catch (e) {
            this.log.info(`lastCommand: ${e}`);
            this.log.debug(e.stack);
        }
    }

    //Calendar
    /**
     * @param {object} mower
     * @param {Array} arr
     * @param {boolean} sec if sec is true, use second mowtime
     */
    async evaluateCalendar(mower, arr, sec) {
        if (arr) {
            const secString = sec ? "2" : "";

            for (let i = 0; i < this.week.length; i++) {
                await this.setState(`${mower.serial_number}.calendar.${this.week[i]}${secString}.startTime`, {
                    val: arr[i][0],
                    ack: true,
                });
                await this.setState(`${mower.serial_number}.calendar.${this.week[i]}${secString}.workTime`, {
                    val: arr[i][1],
                    ack: true,
                });
                await this.setState(`${mower.serial_number}.calendar.${this.week[i]}${secString}.borderCut`, {
                    val: arr[i][2] && arr[i][2] === 1 ? true : false,
                    ack: true,
                });
            }
        }
    }

    /**
     * @param {object} mower
     * @param {Array} arr
     * @param {string} vision
     */
    async evaluateVisionCalendar(mower, arr, vision) {
        if (arr) {
            this.log.debug(`COUNTER: ${arr.length}`);
            this.log.debug(`COUNTER SLOTS: ${this.modules[mower.serial_number]["slots"]}`);
            let time_slots = this.modules[mower.serial_number]["slots"];
            let ishigher = false;
            let islower = 0;
            for (let i = 0; i < 7; i++) {
                const day_slots = arr.filter(item => item.d === i);
                if (day_slots.length > time_slots) {
                    this.log.info(`Device ${mower.serial_number} has more than ${time_slots} mowing times.`);
                    ishigher = true;
                }
                if (day_slots.length > islower) {
                    islower = day_slots.length;
                }
            }
            let week_count = 0;
            let common = {};
            if (ishigher) {
                this.modules[mower.serial_number]["slots"] = islower;
                time_slots = islower;
                for (const day of this.week) {
                    common = {
                        name: objects.weekname[week_count],
                    };
                    await this.createDataPoint(
                        `${mower.serial_number}.calendar.${week_count}_${day}`,
                        common,
                        "channel",
                    );
                    for (let i = 0; i < islower; i++) {
                        common = {
                            name: objects.weekname[week_count],
                        };
                        await this.createDataPoint(
                            `${mower.serial_number}.calendar.${week_count}_${day}.time_${i}`,
                            common,
                            "folder",
                        );
                        for (const o of objects.calendar_vision_rtk) {
                            await this.createDataPoint(
                                `${mower.serial_number}.calendar.${week_count}_${day}.time_${i}.${o._id}`,
                                o.common,
                                o.type,
                                o.native,
                            );
                        }
                        if (vision === "vision" || vision === "cloud") {
                            for (const o of objects.calendar_vision) {
                                await this.createDataPoint(
                                    `${mower.serial_number}.calendar.${week_count}_${day}.time_${i}.${o._id}`,
                                    o.common,
                                    o.type,
                                    o.native,
                                );
                            }
                        }
                    }
                    ++week_count;
                }
            } else if (time_slots != 2 && islower < time_slots) {
                islower = islower < 2 ? 2 : islower;
                this.modules[mower.serial_number]["slots"] = islower;
                time_slots = islower;
                const calendar_dp = await this.getObjectListAsync({
                    startkey: `${this.namespace}.${mower.serial_number}.calendar.`,
                    endkey: `${this.namespace}.${mower.serial_number}.calendar.\u9999`,
                });
                if (calendar_dp && calendar_dp.rows) {
                    const dp = `${this.namespace}.${mower.serial_number}.calendar.1_monday.time_`;
                    for (let i = islower; i < 1440; i++) {
                        const find_dp = calendar_dp.rows.filter(item => item.id === `${dp}${i}`);
                        week_count = 0;
                        if (find_dp.length > 0) {
                            for (const day of this.week) {
                                await this.delObjectAsync(
                                    `${mower.serial_number}.calendar.${week_count}_${day}.time_${i}`,
                                    {
                                        recursive: true,
                                    },
                                );
                                ++week_count;
                            }
                        } else {
                            i = 1440;
                            break;
                        }
                    }
                }
            }
            let x = 0;
            const new_schedule = [];
            for (let i = 0; i < this.week.length; i++) {
                for (let a = 0; a < time_slots; a++) {
                    const empty_schedule = {
                        e: 0,
                        d: 0,
                        s: 0,
                        t: 0,
                        cfg: {
                            cut: {
                                b: 0,
                                z: [],
                            },
                        },
                    };
                    if (vision === "vision") {
                        empty_schedule.cfg.cut.b = 0;
                    } else if (vision === "cloud") {
                        empty_schedule.cfg.cut.b = 0;
                        empty_schedule.cfg.cut.ob = 0;
                    }
                    let t = "00:00";
                    let wt = 0;
                    let cut = false;
                    let e = false;
                    let z = [];
                    if (arr[x] && parseFloat(arr[x].d) === i) {
                        t = arr[x].s === 0 ? "00:00" : this.formatDate(parseFloat(arr[x].s) * 60000, "hh:mm");
                        wt = arr[x].t;
                        e = arr[x].e === 1 ? true : false;
                        z = arr[x].cfg.cut.z;
                        cut = arr[x].cfg && arr[x].cfg.cut && arr[x].cfg.cut.b && arr[x].cfg.cut.b === 1 ? true : false;
                        this.log.debug(JSON.stringify(arr[x]));
                        new_schedule.push(arr[x]);
                        x++;
                    } else {
                        empty_schedule.d = i;
                        new_schedule.push(empty_schedule);
                    }
                    await this.setState(`${mower.serial_number}.calendar.${i}_${this.week[i]}.time_${a}.startTime`, {
                        val: t,
                        ack: true,
                    });
                    await this.setState(`${mower.serial_number}.calendar.${i}_${this.week[i]}.time_${a}.workTime`, {
                        val: wt,
                        ack: true,
                    });
                    if (vision == "vision" || vision == "cloud") {
                        await this.setState(
                            `${mower.serial_number}.calendar.${i}_${this.week[i]}.time_${a}.borderCut`,
                            {
                                val: cut,
                                ack: true,
                            },
                        );
                    }
                    await this.setState(`${mower.serial_number}.calendar.${i}_${this.week[i]}.time_${a}.enabled_time`, {
                        val: e,
                        ack: true,
                    });
                    await this.setState(`${mower.serial_number}.calendar.${i}_${this.week[i]}.time_${a}.zones`, {
                        val: JSON.stringify(z),
                        ack: true,
                    });
                }
            }
            arr = new_schedule;
            return arr;
        }
    }

    extractHidden(body) {
        const returnObject = {};
        if (body) {
            const matches = body.matchAll(/<input (?=[^>]* name=["']([^'"]*)|)(?=[^>]* value=["']([^'"]*)|)/g);
            for (const match of matches) {
                returnObject[match[1]] = match[2];
            }
        }
        return returnObject;
    }

    /**
     * @param {string} id
     */
    stopRainCounter(id) {
        if (this.rainCounterInterval[id]) {
            this.rainCounterInterval[id]["interval"] && this.clearInterval(this.rainCounterInterval[id]["interval"]);
            this.rainCounterInterval[id]["interval"] = null;
            this.rainCounterInterval[id]["count"] = 0;
            this.rainCounterInterval[id]["last"] = 0;
        }
    }

    /**
     * @param {string} id
     * @param {number} value
     */
    async setRainCounter(id, value) {
        await this.setState(`${id}.mower.waitRainCountdown`, {
            val: value,
            ack: true,
        });
    }

    getCodeChallenge() {
        let hash = "";
        let result = "";
        const chars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
        result = "";
        for (let i = 64; i > 0; --i) {
            result += chars[Math.floor(Math.random() * chars.length)];
        }
        result = Buffer.from(result).toString("base64");
        result = result.replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
        hash = crypto.createHash("sha256").update(result).digest("base64");
        hash = hash.replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");

        return [result, hash];
    }

    randomClientid(min, max) {
        const length = Math.floor(Math.random() * (max - min + 1) + min);
        let result = "";
        const characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
        const charactersLength = characters.length;
        for (let i = 0; i < length; i++) {
            result += characters.charAt(Math.floor(Math.random() * charactersLength));
        }
        return result;
    }

    /**
     * @param {number} ms
     */
    sleep(ms) {
        return new Promise(resolve => {
            this.sleepTimer = this.setTimeout(() => {
                resolve;
            }, ms);
        });
    }

    /**
     * @param {() => void} callback Is called when adapter shuts down - callback has to be called under any circumstances!
     */
    async onUnload(callback) {
        try {
            this.setState("info.connection", false, true);
            if (this.remoteMower) {
                this.remoteMower.destroy();
                callback();
                return;
            }
            this.setState("info_mqtt.online", false, true);
            this.refreshTokenTimeout && this.clearTimeout(this.refreshTokenTimeout);
            this.refreshStartTokenTimeout && this.clearTimeout(this.refreshStartTokenTimeout);
            this.timeoutedgeCutDelay && this.clearTimeout(this.timeoutedgeCutDelay);
            this.updateInterval && this.clearInterval(this.updateInterval);
            this.refreshActivity && this.clearInterval(this.refreshActivity);
            this.mqtt_restart && this.clearTimeout(this.mqtt_restart);
            this.sleepTimer && this.clearTimeout(this.sleepTimer);
            this.updateFW && this.clearInterval(this.updateFW);
            for (const mower of this.deviceArray) {
                this.partyModusTimer[mower.serial_number] &&
                    this.clearInterval(this.partyModusTimer[mower.serial_number]);
                this.rainCounterInterval[mower.serial_number] &&
                    this.rainCounterInterval[mower.serial_number]["interval"] &&
                    this.clearInterval(this.rainCounterInterval[mower.serial_number]["interval"]);
            }
            this.refreshTokenInterval && this.clearInterval(this.refreshTokenInterval);
            try {
                if (this.mqtt != null) {
                    if (this.isMqttConneted) {
                        this.mqttC && (await this.mqttC.disconnect());
                    }
                } else {
                    this.mqttC && this.mqttC.end();
                }
            } catch {
                this.mqttC = null;
            }
            callback();
        } catch {
            callback();
        }
    }

    /**
     * @param {string} id Is called if a subscribed state changes
     * @param {ioBroker.State | null | undefined} state
     */
    async onStateChange(id, state) {
        if (state && !state.ack && state.val !== null) {
            const mower_id = id.split(".")[2];
            this.log.debug(`Request SN: ${mower_id}`);
            const command = id.split(".").pop();
            if (command == null) {
                this.log.warn(`Command ${id} not found!`);
                return;
            }
            if (this.appname === "Remote") {
                if (this.remoteMower != null) {
                    if (command == "start") {
                        this.remoteMower.startMower();
                        this.log.debug("Mower start!");
                        this.setState(id, {
                            val: false,
                            ack: true,
                        });
                    } else if (command == "stop") {
                        this.remoteMower.stopMower();
                        this.log.debug("Mower stop!");
                        this.setState(id, {
                            val: false,
                            ack: true,
                        });
                    } else {
                        this.log.debug(`Cannot found command ${command}`);
                    }
                }
                return;
            }
            const check_time = Date.now() - this.poll_check_time[mower_id];
            if (check_time < poll_check && !no_verification.includes(command)) {
                this.log.info(
                    `Min Time between requests is 1000ms. The time between commands was ${check_time} ms. Request ${id} with value ${state.val} was not sended`,
                );
                return;
            }
            if (!this.lastRequest[mower_id]) {
                this.poll_check_time[mower_id] = Date.now();
            }
            const mower = this.deviceArray.find(device => device.serial_number === mower_id);
            if (mower && mower.serial_number != null) {
                this.lastRequest[mower.serial_number] = no_verification.includes(command);
            }
            this.log.debug(`this.modules!  ${JSON.stringify(this.modules)}`);
            this.log.debug(
                `state change: id_____ ${id} Mower ${mower_id}_____${command}______${JSON.stringify(mower)}`,
            );
            if (mower) {
                if (command === "developer_json") {
                    if (!this.md5_user(mower.serial_number)) {
                        return;
                    }
                    try {
                        const dev_json = JSON.parse(state.val.toString());
                        this.sendMessage(JSON.stringify(dev_json), mower.serial_number, id);
                    } catch (e) {
                        this.log.info(`Cannot parse json! - ${e}`);
                    }
                    this.setState(id, { ack: true });
                    return;
                }
                if (command === "oneTimeJsonRTK") {
                    try {
                        const one_json = JSON.parse(state.val.toString());
                        this.sendMessage(`{"cut":${JSON.stringify(one_json)}}`, mower.serial_number, id);
                    } catch (e) {
                        this.log.info(`Cannot parse json! - ${e}`);
                    }
                    this.setState(id, { ack: true });
                    return;
                }
                if (command === "notification") {
                    this.setNotification(id, mower, state);
                    return;
                }
                if (command === "notification_excluded") {
                    this.setNotificationExcluded(id, mower, state);
                    return;
                }
                try {
                    if (command == "state") {
                        if (state.val === true) {
                            this.startMower(mower, id);
                        } else {
                            this.stopMower(mower, id);
                        }
                    } else if (command == "paused") {
                        const pause = typeof state.val === "number" ? state.val : parseInt(state.val.toString());
                        if (pause > 0) {
                            this.sendMessage(`{"sc":{ "paused":${pause}}}`, mower.serial_number, id);
                        }
                    } else if (command == "waitRain") {
                        const rain = typeof state.val === "number" ? state.val : parseInt(state.val.toString());
                        const val = rain < 0 ? 90 : rain;
                        if (val % 30 != 0) {
                            this.log.warn(`Wait Time: Time only in 30 second increments!`);
                            return;
                        }
                        if (typeof val == "number" && val > 720) {
                            this.log.warn("Rain time more than 12 hours is not allowed!");
                            return;
                        }
                        this.sendMessage(`{"rd":${val}}`, mower.serial_number, id);
                        this.log.debug(`Changed time wait after rain to:${val}`);
                    } else if (
                        command === "borderCut" ||
                        command === "startTime" ||
                        command === "workTime" ||
                        command === "cutOverBorderCloud"
                    ) {
                        if (
                            this.deviceType[mower.serial_number] === "vision" ||
                            this.deviceType[mower.serial_number] === "cloud" ||
                            this.deviceType[mower.serial_number] === "rtk"
                        ) {
                            this.changeVisionCfg(id, state.val, mower, false);
                        } else if (this.deviceType[mower.serial_number] === "wire") {
                            this.changeMowerCfg(id, state.val, mower, false);
                        }
                    } else if (command === "enabled_time" || command === "zones") {
                        if (
                            this.deviceType[mower.serial_number] === "vision" ||
                            this.deviceType[mower.serial_number] === "cloud" ||
                            this.deviceType[mower.serial_number] === "rtk"
                        ) {
                            this.changeVisionCfg(id, state.val, mower, false);
                        }
                    } else if (command === "calJson_sendto" && state.val) {
                        if (
                            this.deviceType[mower.serial_number] === "vision" ||
                            this.deviceType[mower.serial_number] === "cloud" ||
                            this.deviceType[mower.serial_number] === "rtk"
                        ) {
                            this.changeVisionCfg(id, state.val, mower, true);
                        } else if (this.deviceType[mower.serial_number] === "wire") {
                            this.changeMowerCfg(id, state.val, mower, true);
                        }
                    } else if (command === "add_timeslot" && state.val) {
                        this.addNewTimeslot(id, mower);
                    } else if (command === "frequency") {
                        if (
                            state.val == 0 ||
                            (parseInt(state.val.toString()) > 0 && parseInt(state.val.toString()) < 65536)
                        ) {
                            this.sendMessage(`{"sc":{ "freq":${state.val}}}`, mower.serial_number, id);
                        } else {
                            this.log.warn(
                                `Only a number between 1 and 65535 is allowed - Value: ${JSON.stringify(state.val)}`,
                            );
                        }
                    } else if (
                        command === "area_0" ||
                        command === "area_1" ||
                        command === "area_2" ||
                        command === "area_3"
                    ) {
                        const area = typeof state.val === "number" ? state.val : parseInt(state.val.toString());
                        this.changeMowerArea(id, area, mower);
                    } else if (command === "startSequence") {
                        this.startSequences(id, state.val, mower);
                    } else if (command === "manuell_update") {
                        const lastTime = await this.getStateAsync(`${mower.serial_number}.activityLog.last_update`);
                        if (state.val && lastTime && lastTime.val && Date.now() - Number(lastTime.val) > not_allowed) {
                            this.createActivityLogStates(mower);
                            this.setState(`${mower.serial_number}.activityLog.manuell_update`, {
                                val: false,
                                ack: true,
                            });
                        } else {
                            const nextTime = not_allowed / 1000;
                            this.log.info(`Manuell update < ${nextTime} sec. is not allowed`);
                        }
                    } else if (command === "pause") {
                        if (state.val === true) {
                            this.sendMessage('{"cmd":2}', mower.serial_number, id);
                        }
                    } else if (command === "mowTimeExtend") {
                        const mowTimeExtend =
                            typeof state.val === "number" ? state.val : parseInt(state.val.toString());
                        this.mowTimeEx(id, mowTimeExtend, mower);
                    } else if (command === "mowerActive") {
                        const val = state.val ? 1 : 0;
                        this.log.debug(`Mow times disabled for 60 minutes`);
                        if (val) {
                            this.sendMessage(`{"sc":{"m":${val},"distm":0}}`, mower.serial_number, id);
                            if (this.partyModusTimer[mower.serial_number]) {
                                this.clearInterval(this.partyModusTimer[mower.serial_number]);
                                this.partyModusTimer[mower.serial_number] = null;
                                this.partyModusTimerCounter[mower.serial_number] = 0;
                            }
                        } else {
                            this.sendPartyModusTimer(id, 60, mower);
                        }
                    } else if (command === "edgecut") {
                        this.edgeCutting(id, state.val, mower);
                    } else if (command === "sendCommand") {
                        this.sendCommand(state.val, mower, id);
                    } else if (command === "oneTimeStart" || command === "oneTimeJson") {
                        this.startOneShedule(id, state.val, mower);
                    } else if (command === "partyModus") {
                        this.sendPartyModus(id, state.val, mower);
                    } else if (command === "partyModusTimer") {
                        this.sendPartyModusTimer(id, state.val, mower);
                    } else if (command === "calJson" || command === "calJson2") {
                        this.changeWeekJson(id, state.val, mower);
                    } else if (command === "AutoLock") {
                        const msg = this.modules[mower.serial_number].al;
                        msg.lvl = state.val ? 1 : 0;
                        if (msg.t % 30 != 0) {
                            this.log.warn(`Lock Time: Time only in 30 second increments!`);
                            return;
                        }
                        if ((msg.t < 0 || msg.t > 600) && msg.lvl === 1) {
                            msg.t = 300;
                        } else if (msg.lvl === 0) {
                            msg.t = 0;
                        }
                        this.sendMessage(`{"al":${JSON.stringify(msg)}}`, mower.serial_number, id);
                    } else if (
                        command === "log_improvement" &&
                        mower &&
                        mower.last_status &&
                        mower.last_status.payload &&
                        mower.last_status.payload.cfg &&
                        mower.last_status.payload.cfg.log &&
                        mower.last_status.payload.cfg.log.imp != null
                    ) {
                        const msg = mower.last_status.payload.cfg.log;
                        msg.imp = state.val ? 1 : 0;
                        this.sendMessage(`{"log":${JSON.stringify(msg)}}`, mower.serial_number, id);
                    } else if (
                        command === "log_troubleshooting" &&
                        mower &&
                        mower.last_status &&
                        mower.last_status.payload &&
                        mower.last_status.payload.cfg &&
                        mower.last_status.payload.cfg.log &&
                        mower.last_status.payload.cfg.log.diag != null
                    ) {
                        const msg = mower.last_status.payload.cfg.log;
                        msg.diag = state.val ? 1 : 0;
                        this.sendMessage(`{"log":${JSON.stringify(msg)}}`, mower.serial_number, id);
                    } else if (command === "AutoLockTimer") {
                        const lock = typeof state.val === "number" ? state.val : parseInt(state.val.toString());
                        if (lock < 0 || lock > 600) {
                            this.log.warn("Please use value between 0 and 600 for Autolocktimer");
                            return;
                        }
                        const msg = this.modules[mower.serial_number].al;
                        msg.t = typeof state.val === "number" ? state.val : parseInt(state.val.toString());
                        if (msg.lvl === 0) {
                            msg.lvl = 1;
                        }
                        if (msg.t % 30 != 0) {
                            this.log.warn(`Lock Time: Time only in 30 second increments!`);
                            return;
                        }
                        this.sendMessage(`{"al":${JSON.stringify(msg)}}`, mower.serial_number, id);
                    } else if (command === "cutOverSlabs") {
                        const msg = {};
                        msg.slab = state.val ? 1 : 0;
                        this.sendMessage(`{"vis":${JSON.stringify(msg)}}`, mower.serial_number, id);
                    } else if (command === "OLMSwitch_Cutting" && this.modules[mower.serial_number].DF) {
                        const msg = this.modules[mower.serial_number].DF;
                        msg.cut = state.val ? 1 : 0;
                        this.sendMessage(`{"modules":{"DF":${JSON.stringify(msg)}}}`, mower.serial_number, id);
                    } else if (command === "OLMSwitch_FastHoming" && this.modules[mower.serial_number].DF) {
                        const msg = this.modules[mower.serial_number].DF;
                        msg.fh = state.val ? 1 : 0;
                        this.sendMessage(`{"modules":{"DF":${JSON.stringify(msg)}}}`, mower.serial_number, id);
                    } else if (command === "height" && this.modules[mower.serial_number].EA) {
                        const msg = this.modules[mower.serial_number].EA;
                        msg.h = typeof state.val === "number" ? state.val : parseInt(state.val.toString());
                        if (msg.h < 30 || msg.h > 60) {
                            this.log.warn(`Only between 30 and 60 are allowed!`);
                            return;
                        }
                        if (msg.h % 5 != 0) {
                            this.log.warn(`Electric adjustment: Unit only in 5 mm increments!`);
                            return;
                        }
                        this.sendMessage(`{"modules":{"EA":${JSON.stringify(msg)}}}`, mower.serial_number, id);
                    } else if (command === "ACS" && this.modules[mower.serial_number].US) {
                        const msg = this.modules[mower.serial_number].US;
                        msg.enabled = state.val || 0;
                        this.sendMessage(`{"modules":{"US":${JSON.stringify(msg)}}}`, mower.serial_number, id);
                    } else if (command === "mqtt_update") {
                        this.refreshMqttData(mower, id);
                    } else if (command === "torque") {
                        const torque = typeof state.val === "number" ? state.val : parseInt(state.val.toString());
                        if (torque < -50 || torque > 50) {
                            return;
                        }
                        const tqval = typeof state.val === "number" ? state.val : parseInt(state.val.toString());
                        this.sendMessage(`{"tq":${tqval}}`, mower.serial_number, id);
                    } else if (command === "reset_battery_time" && state.val) {
                        await this.setState(`${mower.serial_number}.mower.reset_battery_time`, {
                            ack: true,
                        });
                    } else if (command === "reset_blade_time" && state.val) {
                        await this.setState(`${mower.serial_number}.mower.reset_blade_time`, {
                            ack: true,
                        });
                    } else if (command === "firmware_update_start" && state.val) {
                        this.checkfirmware(mower);
                    } else if (command === "multiZones" && state.val) {
                        await this.setState(id, {
                            ack: true,
                        });
                    } else if (command === "sendmultiZonesJson" && state.val) {
                        this.startSequencesVision(id, state.val, mower, true);
                    } else if (
                        command === "zone_id" ||
                        command === "chargingStation" ||
                        command === "borderDistance" ||
                        command === "cutOverBorder" ||
                        command === "zoneIdFrom" ||
                        command === "zoneIdTo" ||
                        command === "tagIdFrom" ||
                        command === "tagIdTo"
                    ) {
                        if (this.deviceType[mower.serial_number] === "version") {
                            this.startSequencesVision(id, state.val, mower, false);
                        }
                    } else if (
                        (command === "reset_blade_time_approved" ||
                            command === "reset_battery_time_approved" ||
                            command === "firmware_update_start_approved") &&
                        state.val
                    ) {
                        this.postRequest(command, mower.serial_number);
                    } else if (command === "zoneKeeper") {
                        const keeper = state.val ? 1 : 0;
                        if (
                            mower.last_status != null &&
                            mower.last_status.payload != null &&
                            mower.last_status.payload.cfg != null &&
                            mower.last_status.payload.cfg.mz != null
                        ) {
                            const area = mower.last_status.payload.cfg.mz;
                            const sum = area.reduce((pv, cv) => {
                                return Number(pv) + Number(cv);
                            }, 0);
                            if (keeper && sum === 0) {
                                this.log.info("Areas are disable! At least one area must be activated!");
                                return;
                            }
                            this.sendMessage(`{"mzk":${keeper}}`, mower.serial_number, id);
                        } else {
                            this.log.debug("Area array not found!");
                        }
                    } else if (
                        command === "zones_id" ||
                        command === "zones_frequency" ||
                        command === "zones_cutting" ||
                        command === "zones_direction" ||
                        command === "zones_height" ||
                        command === "zones_height_fairway" ||
                        command === "zones_overlapping"
                    ) {
                        this.startSequencesRTK(id, state.val, mower, false, command);
                    } else if (command === "zoneJson_sendto" && state.val) {
                        this.startSequencesRTK(id, state.val, mower, true, command);
                    }
                } catch (e) {
                    this.log.error(`Error in ${id} ${e}`);
                    this.log.error(e.stack);
                }
            } else {
                this.log.error(`No mower found!  ${JSON.stringify(mower_id)} - ${id}`);
                this.log.info(`Mower list ${JSON.stringify(this.deviceArray)}`);
            }
        }
    }

    /**
     * @param {string} id
     * @param {object} mower
     * @param {ioBroker.State | null | undefined} state
     */
    setNotificationExcluded(id, mower, state) {
        if (state && state.val != null) {
            let val = state.val;
            if (!this.config.notification) {
                this.log.warn(`Notification is for all devices disabled in the instance setting!!!`);
                val = "4,5,16,18";
            }
            if (!this.modules[mower.serial_number]) {
                this.modules[mower.serial_number] = {};
                this.modules[mower.serial_number]["notify"] = false;
            }
            this.modules[mower.serial_number]["notify_excluded"] = val.toString().replace(/ /g, "").split(",");
            const notify_native = {
                native: {
                    notify: this.modules[mower.serial_number]["notify"],
                    notify_excluded: val,
                },
            };
            this.extendObject(mower.serial_number, notify_native);
            this.log.info(`Notification Error-ID for ${mower.serial_number} changed with ${val}`);
            this.setState(id, { ack: true });
        }
    }

    /**
     * @param {string} id
     * @param {object} mower
     * @param {ioBroker.State | null | undefined} state
     */
    setNotification(id, mower, state) {
        if (state && state.val != null) {
            let val = state.val;
            if (!this.config.notification && state.val) {
                this.log.warn(`Notification is for all devices disabled in the instance setting!!!`);
                val = false;
            }
            if (!this.modules[mower.serial_number]) {
                this.modules[mower.serial_number] = {};
                this.modules[mower.serial_number]["notify_excluded"] = "4,5,16,18".replace(/ /g, "").split(",");
            }
            this.modules[mower.serial_number]["notify"] = val;
            const notify_native = {
                native: {
                    notify: val,
                    notify_excluded: JSON.stringify(this.modules[mower.serial_number]["notify_excluded"]),
                },
            };
            this.extendObject(mower.serial_number, notify_native);
            if (val) {
                this.log.info(`Notification for ${mower.serial_number} activated`);
            } else {
                this.log.info(`Notification for ${mower.serial_number} disabled`);
            }
            this.setState(id, { val: val, ack: true });
        }
    }

    /**
     * @returns Check controller release
     */
    async checkControllerRelease() {
        const jscontroller = await this.getForeignObjectAsync(`system.host.${this.host}`);
        if (jscontroller && jscontroller.common && jscontroller.common.installedVersion != null) {
            if (jscontroller.common.installedVersion >= "5.0.14") {
                return true;
            }
            return false;
        }
        return false;
    }

    /**
     * Load notifications from file
     */
    loadNotifications() {
        try {
            const notify_path = path.join(utils.getAbsoluteDefaultDataDir(), "notifications.json").replace(/\\/g, "/");
            if (fs.existsSync(notify_path)) {
                const data_notify = fs.readFileSync(notify_path, "utf-8");
                return JSON.parse(data_notify);
            }
            this.log.debug(`Cannot read or parse notifications.json!`);
            return {};
        } catch (e) {
            this.log.debug(`Could not read notifications.json: ${e.message}`);
            return {};
        }
    }

    /**
     * Register status/error notification
     *
     * @param {object} id
     * @param {string} action
     * @param {boolean} update
     * @returns {Promise<void>}
     */
    async registerEventNotification(id, action, update) {
        if (!this.notifyAvailable) {
            return;
        }
        //const worx = await this.loadNotifications();
        //const ada = `system.adapter.${this.namespace}`;
        //let notifiy_message = "";
        const lastDevice = await this.getStateAsync(`info.${action}`);
        const arrDevices = lastDevice && typeof lastDevice.val === "string" ? JSON.parse(lastDevice.val) : [];
        //if (worx && worx[action] && worx[action][ada]) {
        //    notifiy_message = worx[action][ada].toString();
        //}
        let send = false;
        if (update) {
            for (const id_message of id) {
                const mowerId = id_message.split(" ");
                this.log.debug(`MowerID: ${mowerId[0]}`);
                if (!this.modules[mowerId[0]] || !this.modules[mowerId[0]]["notify"]) {
                    continue;
                }
                //if (notifiy_message != "" && notifiy_message.indexOf(id_message) === -1) {
                //    send = true;
                //    break;
                //}
                if (!arrDevices.includes(id_message)) {
                    send = true;
                    arrDevices.push(id_message);
                }
            }
        } else {
            const mowerId = id[0].split(" ");
            if (!this.modules[mowerId[0]] || !this.modules[mowerId[0]]["notify"]) {
                return;
            }
            if (!arrDevices.includes(id[0])) {
                send = true;
                arrDevices.push(id[0]);
            }
        }
        this.log.debug(`Action: ${action} - send: ${send}`);
        this.log.debug(`Check: ${JSON.stringify(arrDevices)}`);
        if (send) {
            const new_message = [];
            for (const id_message of arrDevices) {
                const mowerId = id_message.split(" ");
                if (id.includes(id_message)) {
                    new_message.push(id_message);
                    continue;
                }
                if (action === "mowerError") {
                    const err_val = await this.getStateAsync(`${mowerId[0]}.mower.error`);
                    if (err_val && err_val.val != null && typeof err_val.val === "number" && err_val.val > 0) {
                        const messages = error_states[err_val.val]
                            ? ` ${error_states[err_val.val]}`
                            : ` ${err_val.val}`;
                        new_message.push(messages);
                    }
                } else {
                    const sta_val = await this.getStateAsync(`${mowerId[0]}.mower.online`);
                    if (sta_val && sta_val.val != null && !sta_val.val) {
                        this.log.debug(`mowerId2: ${id.includes(id_message)}`);
                        new_message.push(mowerId[0]);
                    }
                }
            }
            this.log.debug(`Send: ${JSON.stringify(new_message)}`);
            if (new_message.length > 0) {
                await this.registerNotification("worx", action, new_message.join(", "));
            }
            await this.setState(`info.${action}`, { val: JSON.stringify(new_message), ack: true });
        } else {
            this.log.debug(`Message for ${JSON.stringify(id)} is available`);
        }
    }

    /**
     * @param {string} id
     * @param {object} mower
     */
    async addNewTimeslot(id, mower) {
        await this.setState(id, { val: false, ack: true });
        if (this.modules[mower.serial_number] == null || this.modules[mower.serial_number].slots == null) {
            this.log.warn(`Cannot found scheduler for device ${mower.serial_number}`);
            return;
        }
        let common = {};
        let week_count = 0;
        const higher_slot = this.modules[mower.serial_number].slots;
        let ob = null;
        if (this.deviceType[mower.serial_number] === "cloud") {
            ob = { ob: 0 };
        }
        for (const day of this.week) {
            mower.last_status.payload.cfg.sc.slots.push({
                e: 0,
                d: week_count,
                s: 0,
                t: 0,
                cfg: {
                    cut: {
                        b: 0,
                        z: [],
                        ...ob,
                    },
                },
            });
            for (let i = higher_slot; i < higher_slot + 1; i++) {
                common = {
                    name: objects.weekname[week_count],
                };
                await this.createDataPoint(
                    `${mower.serial_number}.calendar.${week_count}_${day}.time_${i}`,
                    common,
                    "folder",
                );
                for (const o of objects.calendar_vision) {
                    await this.createDataPoint(
                        `${mower.serial_number}.calendar.${week_count}_${day}.time_${i}.${o._id}`,
                        o.common,
                        o.type,
                        o.native,
                    );
                }
                if (this.deviceType[mower.serial_number] === "cloud") {
                    for (const o of objects.calendar_vision_cloud) {
                        await this.createDataPoint(
                            `${mower.serial_number}.calendar.${week_count}_${day}.time_${i}.${o._id}`,
                            o.common,
                            o.type,
                            o.native,
                        );
                    }
                }
            }
            ++week_count;
        }
        ++this.modules[mower.serial_number].slots;
        mower.last_status.payload.cfg.sc.slots.sort((a, b) => {
            return a.d - b.d || a.s - b.s;
        });
    }

    /**
     * @param {string} id
     * @param {object} state
     * @param {object} mower
     * @param {boolean} send
     * @param {string} command
     */
    async startSequencesRTK(id, state, mower, send, command) {
        if (send) {
            const load_mz = await this.getStateAsync(`${mower.serial_number}.rtk_zones.zoneJson_tosend`);
            if (!load_mz || !load_mz.val) {
                this.log.warn(`Cannot load RTK json Zones: ${JSON.stringify(load_mz)}`);
                return;
            }
            let mz = {};
            load_mz.val = typeof load_mz.val === "string" ? load_mz.val : load_mz.val.toString();
            try {
                mz = JSON.parse(load_mz.val);
            } catch (e) {
                this.log.warn(`Cannot parse json RTK Zones: ${JSON.stringify(load_mz)} - ${e}`);
                return;
            }
            if (mz) {
                if (Array.isArray(mz) && mz.length > 0) {
                    for (const id of mz) {
                        if (id.cfg.sc.freq > 65535) {
                            this.log.warn(`Frequency higher 65535 is not allowed - ${id.cfg.sc.freq}`);
                            return;
                        }
                        if (id.cfg.cut.t > 5) {
                            this.log.warn(`Cutting pattern higher 5 is not allowed - ${id.cfg.cut.t}`);
                            return;
                        }
                        if (id.cfg.cut.d > 359) {
                            this.log.warn(`Cut direction higher 359 is not allowed - ${id.cfg.cut.d}`);
                            return;
                        }
                        if (id.cfg.cut.co && id.cfg.cut.co > 100) {
                            this.log.warn(`Cut overlapping higher 359 is not allowed - ${id.cfg.cut.d}`);
                            return;
                        }
                        if (id.cfg.modules && id.cfg.modules.EA && id.cfg.modules.EA.h) {
                            if (id.cfg.modules.EA.h < 30 || id.cfg.modules.EA.h > 60) {
                                this.log.warn(`Only between 30 and 60 are allowed! - ${id.cfg.modules.EA.h}`);
                                return;
                            }
                            if (id.cfg.modules.EA.h % 5 != 0) {
                                this.log.warn(
                                    `Electric adjustment: Unit only in 5 mm increments! - ${id.cfg.modules.EA.h}`,
                                );
                                return;
                            }
                        }
                        if (id.cfg.modules && id.cfg.modules.EA && id.cfg.modules.EA.sh) {
                            if (id.cfg.modules.EA.sh < 20 || id.cfg.modules.EA.sh > 40) {
                                this.log.warn(`Only between 30 and 60 are allowed! - ${id.cfg.modules.EA.sh}`);
                                return;
                            }
                            if (id.cfg.modules.EA.sh % 5 != 0) {
                                this.log.warn(
                                    `Electric adjustment: Unit only in 5 mm increments! - ${id.cfg.modules.EA.sh}`,
                                );
                                return;
                            }
                        }
                    }
                    this.log.debug(`ZoneRTK send: - ${JSON.stringify(state)}`);
                    this.sendMessage(`{"zs":${JSON.stringify(mz)}}`, mower.serial_number, id);
                    await this.setState(id, {
                        val: false,
                        ack: true,
                    });
                } else {
                    this.log.info(`State zoneJson_tosend have a wrong type! - ${mz}`);
                }
            } else {
                this.log.info(`State zoneJson_tosend is empty!`);
            }
            return;
        }
        const secsplit = id.split(".")[id.split(".").length - 2];
        const zone_id = await this.getStateAsync(
            `${mower.serial_number}.${objects.rtk_channel[0]._id}.${secsplit}.zones_id`,
        );
        if (zone_id && zone_id.val != null) {
            const zs = mower.last_status.payload.cfg.rtk.zs.find(zone => zone.id === zone_id.val);
            if (zs) {
                this.log.debug(`zs: ${JSON.stringify(zs)}`);
                if (command === "zones_frequency") {
                    if (zs.cfg.sc.freq > 65535) {
                        this.log.warn(`Frequency higher 65535 is not allowed - ${zs.cfg.sc.freq}`);
                        return;
                    }
                    zs.cfg.sc.freq = state;
                } else if (command === "zones_cutting") {
                    if (zs.cfg.cut.t > 5) {
                        this.log.warn(`Cutting pattern higher 5 is not allowed - ${zs.cfg.cut.t}`);
                        return;
                    }
                    zs.cfg.cut.t = state;
                } else if (command === "zones_direction") {
                    if (zs.cfg.cut.d > 359) {
                        this.log.warn(`Cut direction higher 359 is not allowed - ${zs.cfg.cut.d}`);
                        return;
                    }
                    zs.cfg.cut.d = state;
                } else if (command === "zones_height") {
                    if (zs.cfg.modules.EA.h < 30 || zs.cfg.modules.EA.h > 60) {
                        this.log.warn(`Only between 30 and 60 are allowed! - ${zs.cfg.cut.modules.EA.h}`);
                        return;
                    }
                    if (zs.cfg.modules.EA.h % 5 != 0) {
                        this.log.warn(`Electric adjustment: Unit only in 5 mm increments! - ${zs.cfg.modules.EA.h}`);
                        return;
                    }
                    zs.cfg.modules.EA.h = state;
                } else if (command === "zones_height_fairway") {
                    if (zs.cfg.modules.EA.sh < 20 || zs.cfg.modules.EA.sh > 40) {
                        this.log.warn(`Only between 30 and 60 are allowed! - ${zs.cfg.modules.EA.sh}`);
                        return;
                    }
                    if (zs.cfg.modules.EA.sh % 5 != 0) {
                        this.log.warn(`Electric adjustment: Unit only in 5 mm increments! - ${zs.cfg.modules.EA.sh}`);
                        return;
                    }
                    zs.cfg.modules.EA.sh = state;
                } else if (command === "zones_overlapping") {
                    if (zs.cfg.cut.co && zs.cfg.cut.co > 100) {
                        this.log.warn(`Cut overlapping higher 359 is not allowed - ${zs.cfg.cut.d}`);
                        return;
                    }
                    zs.cfg.cut.co = state;
                } else {
                    this.log.warn(`Cannot found command - ${command}!`);
                    return;
                }
                await this.setState(`${mower.serial_number}.rtk_zones.zoneJson_tosend`, {
                    val: JSON.stringify(mower.last_status.payload.cfg.rtk.zs),
                    ack: true,
                });
                await this.setState(id, {
                    ack: true,
                });
            } else {
                this.log.warn(`Cannot found zones!`);
            }
        } else {
            this.log.warn(`Cannot found zone-id!`);
        }
    }

    /**
     * @param {string} id
     * @param {object} state
     * @param {object} mower
     * @param {boolean} send
     */
    async startSequencesVision(id, state, mower, send) {
        const load_mz = await this.getStateAsync(`${mower.serial_number}.multiZones.multiZones`);
        if (!load_mz || !load_mz.val) {
            this.log.warn(`Cannot load json multiZones: ${JSON.stringify(load_mz)}`);
            return;
        }
        let mz = {};
        load_mz.val = typeof load_mz.val === "string" ? load_mz.val : load_mz.val.toString();
        try {
            mz = JSON.parse(load_mz.val);
        } catch (e) {
            this.log.warn(`Cannot parse json multiZones: ${JSON.stringify(load_mz)} - ${e}`);
            return;
        }
        if (send) {
            let isOK = true;
            let first = true;
            let isCS = 0;
            let isBC = 0;
            let check_id = 1;
            if (mz) {
                if (mz.p && Array.isArray(mz.p)) {
                    if (mz.s && Array.isArray(mz.s)) {
                        for (const id of mz.s) {
                            if (
                                id.id == null ||
                                id.c == null ||
                                !id.cfg ||
                                !id.cfg.cut ||
                                id.cfg.cut.bd == null ||
                                id.cfg.cut.ob == null
                            ) {
                                isOK = false;
                                this.log.warn(`multiZoneVision: Missing key - ${JSON.stringify(state)}`);
                                continue;
                            }
                            if (first) {
                                first = false;
                                isBC = id.cfg.cut.ob;
                            }
                            if (id.id > check_id) {
                                isOK = false;
                                this.log.warn(
                                    `multiZoneVision: Key s is sorted incorrectly - ${JSON.stringify(state)}`,
                                );
                            }
                            if (
                                id.cfg.cut.bd != 50 &&
                                id.cfg.cut.bd != 100 &&
                                id.cfg.cut.bd != 150 &&
                                id.cfg.cut.bd != 200
                            ) {
                                isOK = false;
                                this.log.warn(
                                    `multiZoneVision: BorderCut - ${JSON.stringify(
                                        id.cfg.cut.bd,
                                    )} is not allowed. Allowed is 50, 100, 150 and 200!`,
                                );
                            } else if (id.cfg.cut.ob != isBC) {
                                isOK = false;
                                this.log.warn(
                                    `multiZoneVision: Different "go over slabs" per-zone is not allowed - ${JSON.stringify(
                                        state,
                                    )}`,
                                );
                            } else if (id.cfg.cut.ob > 1) {
                                isOK = false;
                                this.log.warn(
                                    `multiZoneVision: Key ob greather 1 is not allowed - ${JSON.stringify(
                                        id.cfg.cut.ob,
                                    )}`,
                                );
                            } else if (id.c > 1) {
                                isOK = false;
                                this.log.warn(
                                    `multiZoneVision: Key c greather 1 is not allowed - ${JSON.stringify(id.c)}`,
                                );
                            } else if (id.c == 1 && isCS == 0) {
                                isCS = 1;
                            } else if (id.c > 0 && isCS == 1) {
                                isOK = false;
                                this.log.warn(
                                    `multiZoneVision: Charging station only possible in one zone - ${JSON.stringify(
                                        state,
                                    )}`,
                                );
                            }
                            ++check_id;
                            isBC = id.cfg.cut.ob;
                            if (!isOK) {
                                break;
                            }
                        }
                    } else {
                        this.log.warn(`multiZoneVision: Missing key s - ${JSON.stringify(state)}`);
                        isOK = false;
                    }
                } else {
                    this.log.warn(`multiZoneVision: Missing key p - ${JSON.stringify(state)}`);
                    isOK = false;
                }
            } else {
                this.log.warn(`multiZoneVision: Missing key mz - ${JSON.stringify(state)}`);
                isOK = false;
            }
            if (isOK) {
                this.log.debug(`multiZoneVision send: - ${JSON.stringify(state)}`);
                this.sendMessage(`{"mz":${JSON.stringify(mz)}}`, mower.serial_number, id);
            }
            await this.setState(id, {
                val: false,
                ack: true,
            });
        } else {
            await this.setState(id, {
                ack: true,
            });
            const third = id.split(".")[4];
            const att = third == "zones" ? "s" : "p";
            const second = id.split(".")[5];
            const array_pos = parseInt(second.split("_")[1]);
            const command = id.split(".").pop();
            if (mz && mz[att] && mz[att][array_pos]) {
                switch (command) {
                    case "zone_id":
                        return;
                    case "chargingStation":
                        if (state != 0 && state != 1) {
                            this.log.warn(`Only 0 or 1 possible - ${state}`);
                            return;
                        }
                        mz[att][array_pos].c = state;
                        break;
                    case "borderDistance":
                        if (state != 50 && state != 100 && state != 150 && state != 200) {
                            this.log.warn(`Possible distance is 50, 100, 150 and 200. - ${state}`);
                            return;
                        }
                        mz[att][array_pos].cfg.cut.bd = state;
                        break;
                    case "cutOverBorder":
                        if (state != 0 && state != 1) {
                            this.log.warn(`Only 0 or 1 possible - ${state}`);
                            return;
                        }
                        mz[att][array_pos].cfg.cut.ob = state;
                        break;
                    case "zoneIdFrom":
                        mz[att][array_pos].z1 = state;
                        break;
                    case "zoneIdTo":
                        mz[att][array_pos].z2 = state;
                        break;
                    case "tagIdFrom":
                        mz[att][array_pos].t1 = state;
                        break;
                    case "tagIdTo":
                        mz[att][array_pos].t2 = state;
                        break;
                    default:
                        this.log.warn(`Cannot found command ${command}`);
                        return;
                }
                await this.setState(`${mower.serial_number}.multiZones.multiZones`, {
                    val: JSON.stringify(mz),
                    ack: true,
                });
            }
        }
    }

    /**
     * @param {object} mower
     */
    async checkfirmware(mower) {
        const fw = await this.getStateAsync(`${mower.serial_number}.mower.firmware`);
        const fw_ava = await this.getStateAsync(`${mower.serial_number}.mower.firmware_available`);
        if (!fw || !fw_ava || fw == fw_ava) {
            this.log.debug(`No update found. Start request to Worx.`);
            this.updateFirmware();
            await this.setState(`${mower.serial_number}.mower.firmware_update_start`, {
                val: false,
                ack: true,
            });
            return;
        }
        await this.setState(`${mower.serial_number}.mower.firmware_update_start`, {
            ack: true,
        });
    }

    /**
     * @param {string} command
     * @param {string} device
     */
    async postRequest(command, device) {
        let status = null;
        let check = null;
        if (command === "reset_blade_time_approved") {
            status = await this.getStateAsync(`${device}.mower.reset_blade_time`);
            if (status != null && status.val) {
                this.log.debug(`Reset blade time!`);
                check = await this.apiRequest(`product-items/${device}/counters/blade/reset`, false, "post");
                this.log.debug(`Receive: Reset blade time - ${JSON.stringify(check)}`);
                if (check) {
                    await this.setState(`${device}.mower.reset_blade_time`, {
                        val: false,
                        ack: true,
                    });
                    await this.setState(`${device}.mower.reset_blade_time_approved`, {
                        val: false,
                        ack: true,
                    });
                }
            }
        } else if (command === "reset_battery_time_approved") {
            status = await this.getStateAsync(`${device}.mower.reset_battery_time`);
            if (status != null && status.val) {
                this.log.debug(`Reset battery time!`);
                check = await this.apiRequest(`product-items/${device}/counters/battery/reset`, false, "post");
                this.log.debug(`Receive: Reset battery time - ${JSON.stringify(check)}`);
                if (check) {
                    await this.setState(`${device}.mower.reset_battery_time`, {
                        val: false,
                        ack: true,
                    });
                    await this.setState(`${device}.mower.reset_battery_time_approved`, {
                        val: false,
                        ack: true,
                    });
                }
            }
        } else if (command === "firmware_update_start_approved") {
            status = await this.getStateAsync(`${device}.mower.firmware_update_start`);
            if (status != null && status.val) {
                this.log.debug(`Start Firmware Update!`);
                check = await this.apiRequest(`product-items/${device}/firmware-upgrade?`, false, "post");
                this.log.debug(`Receive: Start Firmware Update - ${JSON.stringify(check)}`);
                if (check != null) {
                    this.log.debug(`Start firmware update has been sent.`);
                } else {
                    this.log.debug(`Unknown error during update!`);
                }
            } else {
                this.log.warn(`First set firmware_update_start on true!`);
            }
            await this.setState(`${device}.mower.firmware_update_start`, {
                val: false,
                ack: true,
            });
            await this.setState(`${device}.mower.firmware_update_start_approved`, {
                val: false,
                ack: true,
            });
            return;
        }
        if (check && check["serial_number"] != null) {
            const new_data = await this.cleanupRaw(check);
            await this.createParentChannels(`${check["serial_number"]}.rawMqtt`, new_data);
            this.json2iob.parse(`${check["serial_number"]}.rawMqtt`, new_data, {
                forceIndex: true,
                preferedArrayName: "",
            });
        } else {
            this.log.info(`The reset didn't work.`);
        }
    }

    /**
     * @param {object} mower
     * @param {string} command
     */
    async refreshMqttData(mower, command) {
        if (!mower && !mower.serial_number) {
            this.log.debug("refreshMqttData: Could not find a mower");
            return;
        }
        try {
            const actual_ts = Date.now();
            // ToDo delete namespace
            const value_check = await this.getObjectAsync(
                `${this.namespace}.${mower.serial_number}.mower.mqtt_update_count`,
            );
            if (value_check) {
                if (actual_ts - 86400000 > value_check.native.NEXT) {
                    // every 10min 1000*60*10*144 = 86400000
                    value_check.native.NEXT = actual_ts;
                    value_check.native.MIN = 0;
                    value_check.native.TIMES = 0;
                    this.log.debug("Start new counter");
                }
                const date = new Date(value_check.native.NEXT + 86400000);
                const next_start = `${date.getDate()}/${
                    date.getMonth() + 1
                }/${date.getFullYear()} ${date.getHours()}:${date.getMinutes()}:${date.getSeconds()}`;
                if (value_check.native.MAX > 200 || value_check.native.MAX < 200) {
                    value_check.native.MAX = 200;
                }
                if (value_check.native.NEXT === 0) {
                    value_check.native.NEXT = actual_ts;
                }
                if (actual_ts - value_check.native.TIMES < mqtt_poll_max) {
                    this.log.info("Updating less than 1 minute is not allowed.");
                    return;
                }
                ++value_check.native.MIN;
                if (value_check.native.MIN > value_check.native.MAX) {
                    this.log.info(`Max. 200 updates for today have been used. Next refresh possible: ${next_start}`);
                    return;
                }
                value_check.native.TIMES = actual_ts;
                // ToDo change setForeignObjectAsync to extendObject
                await this.setObjectAsync(
                    `${this.namespace}.${mower.serial_number}.mower.mqtt_update_count`,
                    value_check,
                );
                this.setState(`${mower.serial_number}.mower.mqtt_update_count`, {
                    val: value_check.native.MIN,
                    ack: true,
                });
                this.setState(`${mower.serial_number}.mower.mqtt_update`, {
                    val: false,
                    ack: true,
                });
            }
            this.sendPing(mower, false, "", command);
        } catch (e) {
            this.log.error(`refreshMqttData: ${e}`);
        }
    }

    async sendPing(mower, no_send, merge_message, command) {
        const language =
            mower.last_status &&
            mower.last_status.payload &&
            mower.last_status.payload.cfg &&
            mower.last_status.payload.cfg.lg
                ? mower.last_status.payload.cfg.lg
                : "de";
        const mowerSN = mower.serial_number;
        const now = new Date();
        let vision = {};
        if (this.deviceType[mower.serial_number] === "vision" || this.deviceType[mower.serial_number] === "cloud") {
            vision = {
                uuid: mower.uuid,
                tm: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString(),
            };
        } else {
            vision = {
                sn: mowerSN,
                // Important: Send the time in your local timezone, otherwise mowers clock will be wrong.
                tm: `${`0${now.getHours()}`.slice(-2)}:${`0${now.getMinutes()}`.slice(-2)}:${`0${now.getSeconds()}`.slice(
                    -2,
                )}`,
                dt: `${`0${now.getDate()}`.slice(-2)}/${`0${now.getMonth() + 1}`.slice(-2)}/${now.getFullYear()}`,
            };
        }
        const message = {
            id: 1024 + Math.floor(Math.random() * (65535 - 1025)),
            cmd: 0,
            lg: language,
            ...vision,
            ...merge_message,
        };
        this.log.debug(`Start MQTT ping: ${JSON.stringify(message)}`);
        if (no_send) {
            return message;
        }
        this.sendMessage(JSON.stringify(message), mowerSN, command);
    }

    /**
     * @param {object} mower
     * @param {string} command
     */
    async startMower(mower, command) {
        this.log.debug(`Start mower ${JSON.stringify(mower)}`);

        if (
            mower != null &&
            mower.last_status != null &&
            mower.last_status.payload &&
            mower.last_status.payload.dat &&
            (mower.last_status.payload.dat.ls === 1 || mower.last_status.payload.dat.ls === 34) &&
            mower.last_status.payload.dat.le === 0
        ) {
            this.sendMessage('{"cmd":1}', mower.serial_number, command); //start code for mower
            this.log.debug("Start mower");
        } else {
            this.log.warn(
                "Can not start mower because he is not at home or there is an error please verify mower state",
            );
            this.setState(`${mower.serial_number}.mower.state`, {
                val: false,
                ack: true,
            });
        }
    }

    /**
     * @param {object} mower
     * @param {string} command
     */
    stopMower(mower, command) {
        if (
            mower != null &&
            mower.last_status != null &&
            mower.last_status.payload &&
            mower.last_status.payload.dat &&
            mower.last_status.payload.dat.ls === 7 &&
            mower.last_status.payload.dat.le === 0
        ) {
            this.sendMessage('{"cmd":3}', mower.serial_number, command); //"Back to home" code for mower
            this.log.debug("mower going back home");
        } else {
            this.log.warn("Can not stop mower because he did not mow or there is an error");
            this.setState(`${mower.serial_number}.mower.state`, {
                val: true,
                ack: true,
            });
        }
    }

    /**
     * @param {string} id id of state
     * @param {any} value string of Json
     * @param {object} mower object of mower that changed
     */
    async startOneShedule(id, value, mower) {
        let msgJson;
        const idType = id.split(".")[4];

        if (idType === "oneTimeStart") {
            const bc = await this.getStateAsync(`${mower.serial_number}.mower.oneTimeWithBorder`);
            const wtm = await this.getStateAsync(`${mower.serial_number}.mower.oneTimeWorkTime`);
            if (bc && wtm) {
                if (wtm.val === 0) {
                    this.log.info("Datapoint oneTimeWorkTime with value 0 is not allowed!");
                    return;
                }
                if (typeof wtm.val == "number" && wtm.val % 30 != 0) {
                    this.log.warn(`Work Time: Time only in 30 second increments!`);
                    return;
                }
                if (typeof wtm.val == "number" && wtm.val > 480) {
                    this.log.warn("Working time more than 8 hours is not allowed!");
                    return;
                }
                if (this.deviceType[mower.serial_number] === "vision") {
                    let zone_array;
                    const zones = await this.getStateAsync(`${mower.serial_number}.mower.oneTimeZones`);
                    try {
                        if (zones != null && zones.val != null) {
                            zone_array = JSON.stringify(zones.val);
                        } else {
                            zone_array = [];
                        }
                    } catch {
                        zone_array = [];
                    }
                    msgJson = {
                        once: {
                            time: wtm.val,
                            cfg: {
                                cut: {
                                    b: bc.val ? 1 : 0,
                                    z: zone_array,
                                },
                            },
                        },
                    };
                } else if (this.deviceType[mower.serial_number] === "cloud") {
                    return;
                } else {
                    msgJson = {
                        ots: {
                            bc: bc.val ? 1 : 0,
                            wtm: wtm.val,
                        },
                    };
                }
                this.setState(`${mower.serial_number}.mower.oneTimeStart`, {
                    val: false,
                    ack: true,
                });
            }
        } else if (idType === "oneTimeJson") {
            try {
                let time_check = null;
                let border_check = null;
                if (this.deviceType[mower.serial_number] === "vision") {
                    msgJson = JSON.parse(value);
                    msgJson = { once: { ...msgJson } };
                    time_check = msgJson.once.time;
                    border_check = msgJson.once.cfg.cut.b;
                } else if (this.deviceType[mower.serial_number] === "cloud") {
                    return;
                } else {
                    msgJson = JSON.parse(value);
                    msgJson = { ots: { ...msgJson } };
                    time_check = msgJson.ots.wtm;
                    border_check = msgJson.ots.bc;
                }
                if (time_check == null || border_check == null) {
                    this.log.error('ONETIMESHEDULE: NO vailed format. Must contain "bc" and "wtm" or "time" and "b"');
                    return;
                }
                if (time_check === 0) {
                    this.log.info("Datapoint oneTimeJson (wtm or time) with value 0 is not allowed!");
                    return;
                }
                if (typeof time_check == "number" && time_check % 30 != 0) {
                    this.log.warn(`Work Time: Time only in 30 second increments!`);
                    return;
                }
                if (typeof time_check == "number" && time_check > 480) {
                    this.log.warn("Working time more than 8 hours is not allowed!");
                    return;
                }
            } catch (e) {
                this.log.error(`ONETIMESCHEDULE: NO valid JSON format - ${e}`);
                return;
            }
        }

        this.log.debug(`ONETIMESCHEDULE: ${JSON.stringify(msgJson)}`);
        this.sendMessage(`{"sc":${JSON.stringify(msgJson)}}`, mower.serial_number, id);
    }

    /**
     * @param {string} id id of state
     * @param {any} value string of Json
     * @param {object} mower object of mower that changed
     */
    async changeWeekJson(id, value, mower) {
        if (mower && mower.auto_schedule) {
            this.log.info(`Automatic mowing plan active! Times cannot be changed.`);
            return;
        }
        let msgJson;
        const sheduleSel = id.split(".")[4].search("2") === -1 ? "d" : "dd";
        let fail = false;
        // const idType = id.split(".")[4];
        if (
            !mower.last_status ||
            !mower.last_status.payload ||
            !mower.last_status.payload.cfg ||
            !mower.last_status.payload.cfg.sc
        ) {
            // check if config exist
            this.log.warn(
                `Cant send command because cfg.sc is missing from cloud exist please try again later. last message: ${JSON.stringify(
                    mower.last_status,
                )}`,
            );
            return;
        }
        const message = mower.last_status.payload.cfg.sc;

        message.ots && delete message.ots;
        message.distm && delete message.distm;

        try {
            msgJson = JSON.parse(value);
            if (msgJson.length !== 7) {
                this.log.error("CALJSON: Json length not correct must be 7 Days");
                fail = true;
            }

            for (const element of msgJson) {
                this.log.debug(`CALJSON: ${JSON.stringify(element)}`);
                if (element.length !== 3) {
                    this.log.error("CALJSON: Arguments missing!!");
                    fail = true;
                }
                if (element[2] === 0 || element[2] === 1) {
                    // no vailed border value
                } else {
                    this.log.error("CALJSON: Bordercut shoulg be 0 or 1!!");
                    fail = true;
                }
                const h = element[0].split(":")[0];
                const m = element[0].split(":")[1];
                this.log.debug(`h: ${h} m: ${m}`);
                if (h < 0 || h > 23 || m < 0 || m > 59) {
                    this.log.error("CALJSON: Start time is not correct!!");
                    fail = true;
                }

                if (element[1] < 0 || element[1] > 1440) {
                    this.log.error("Time out of range 0 min < time < 1440 min.");
                    fail = true;
                }
            }

            this.log.debug(`CALJSON length: ${msgJson.length}`);
        } catch (e) {
            this.log.error(`CALJSON: NO valid JSON format - ${e}`);
            fail = true;
        }

        fail && this.log.debug(`FAIL: ${fail} CALJSON: ${JSON.stringify(msgJson)}`);
        message[sheduleSel] = msgJson;
        if (!fail) {
            this.sendMessage(`{"sc":${JSON.stringify(message)}}`, mower.serial_number, id);
        }
    }

    /**
     * @param {string} id id of state
     * @param {any} value value that changed
     * @param {object} mower object of mower that changed
     * @param {boolean} send
     */
    async changeVisionCfg(id, value, mower, send) {
        if (!mower.last_status) {
            // check if config exist
            this.log.warn(`Missing last_status from mower ${mower.serial_number} cannot send command`);
            return;
        }
        if (
            !mower.last_status.payload ||
            mower.last_status.payload.cfg == null ||
            mower.last_status.payload.cfg.sc == null ||
            mower.last_status.payload.cfg.sc.slots == null
        ) {
            // check if config exist
            this.log.warn(
                `Cant send command because no Configdata from cloud exist please try again later. last message: ${JSON.stringify(
                    mower.last_status.payload,
                )}`,
            );
            return;
        }
        if (mower && mower.auto_schedule && send) {
            this.log.info(`Automatic mowing plan active! Times cannot be changed.`);
            return;
        }
        if (send) {
            const message = await this.getStateAsync(`${mower.serial_number}.calendar.calJson_tosend`);
            const schedule_new = [];
            if (message != null && message.val != null && message.val != "") {
                try {
                    let message_dp;
                    if (typeof message.val === "object") {
                        message_dp = JSON.parse(JSON.stringify(message.val));
                    } else if (typeof message.val === "string") {
                        message_dp = JSON.parse(message.val);
                    }
                    for (const slot of message_dp) {
                        if (slot.s !== 0 || slot.t !== 0) {
                            this.log.debug(JSON.stringify(slot));
                            schedule_new.push(slot);
                        }
                    }
                    if (schedule_new.length > 0) {
                        schedule_new.sort((a, b) => {
                            return a.d - b.d || a.s - b.s;
                        });
                    } else {
                        this.log.info(`All timeslots deleted!!!`);
                    }
                    this.log.debug(`Send Schedule: ${JSON.stringify(schedule_new)}`);
                    this.sendMessage(`{"sc":{"slots":${JSON.stringify(schedule_new)}}}`, mower.serial_number, id);
                    this.setState(`${mower.serial_number}.calendar.calJson_sendto`, {
                        val: false,
                        ack: true,
                    });
                } catch (e) {
                    this.log.info(`Send new schedule is not possible! - ${e}`);
                }
            }
            return;
        }
        const arr = id.split(".");
        const scheduleSelect = arr[5].split("_").pop();
        if (scheduleSelect == null) {
            this.log.warn(`Cannot find schedule time - ${arr[5]}`);
            return;
        }
        const message = mower.last_status.payload.cfg.sc.slots;
        const arr_day = arr[4].split("_")[1];
        this.log.debug(`Dayname: ${arr_day}`);
        let dayID = this.week.indexOf(arr_day);
        dayID = parseInt(dayID.toString()) * this.modules[mower.serial_number]["slots"] + parseInt(scheduleSelect);
        this.log.debug(`day: ${arr[4]} scheduleSelect: ${scheduleSelect} dID: ${dayID}`);
        try {
            if (arr[6] === "borderCut") {
                message[dayID].cfg.cut.b = value ? 1 : 0;
            } else if (arr[6] === "cutOverBorderCloud") {
                message[dayID].cfg.cut.ob = value ? 1 : 0;
            } else if (arr[6] === "workTime") {
                const max = 1440 - message[dayID].s;
                this.log.debug(`value: ${value} max: ${max} dID: ${dayID}`);
                if (value >= 0 && value <= max) {
                    message[dayID].t = parseInt(value);
                } else {
                    this.log.error("Time out of range 0 min < time < 1440 min.");
                    return;
                }
            } else if (arr[6] === "startTime") {
                const t = value.split(":");
                const h = parseInt(t[0]);
                const m = parseInt(t[1]);
                this.log.debug(`h: ${h} m: ${m} dID: ${dayID}`);
                if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
                    message[dayID].s = h * 60 + m;
                } else {
                    this.log.error('Time out of range: e.g "10:00"');
                    return;
                }
            } else if (arr[6] === "enabled_time") {
                message[dayID].e = value ? 1 : 0;
            } else if (arr[6] === "zones") {
                try {
                    message[dayID].cfg.cut.z = JSON.parse(value);
                } catch (e) {
                    this.log.error(`Cannot parse zones - ${JSON.stringify(value)} - ${e}`);
                    return;
                }
            } else {
                this.log.error("Something went wrong while setting new mower times");
                return;
            }
        } catch (e) {
            this.log.error(`Error while setting mower time: ${e}`);
            return;
        }
        this.log.debug(`Mowing time change at time_${scheduleSelect} to: ${JSON.stringify(message)}`);
        this.setState(`${mower.serial_number}.calendar.calJson_tosend`, {
            val: JSON.stringify(message),
            ack: true,
        });
    }

    /**
     * @param {string} id id of state
     * @param {any} value value that changed
     * @param {object} mower object of mower that changed
     * @param {boolean} send
     */
    async changeMowerCfg(id, value, mower, send) {
        const val = value;
        let sval;
        let dayID;

        if (!mower.last_status) {
            // check if config exist
            this.log.warn(`Missing last_status from mower ${mower.serial_number} cannot send command`);
            return;
        }
        if (!mower.last_status.payload || mower.last_status.payload.cfg == null) {
            // check if config exist
            this.log.warn(
                `Cant send command because no Configdata from cloud exist please try again later. last message: ${JSON.stringify(
                    mower.last_status.payload,
                )}`,
            );
            return;
        }
        if (mower && mower.auto_schedule && send) {
            this.log.info(`Automatic mowing plan active! Times cannot be changed.`);
            return;
        }
        if (send) {
            const message = await this.getStateAsync(`${mower.serial_number}.calendar.calJson_tosend`);
            if (message != null && message.val != "") {
                try {
                    this.sendMessage(`{"sc":${message.val}}`, mower.serial_number, id);
                    this.setState(`${mower.serial_number}.calendar.calJson_sendto`, {
                        val: false,
                        ack: true,
                    });
                } catch (e) {
                    this.log.info(`Send new schedule is not possible! - ${e}`);
                }
            }
            return;
        }
        //find number 2 for second shedule
        const sheduleSel = id.split(".")[4].search("2") === -1 ? "d" : "dd";
        const message = mower.last_status.payload.cfg.sc; // set actual values
        //let fullMessage = mower.last_status.payload.cfg.sc;

        if (message == null) {
            this.log.warn("try again later!");
            return;
        }
        message.ots && delete message.ots;
        message.distm && delete message.distm;

        const valID = ["startTime", "workTime", "borderCut"].indexOf(id.split(".")[5]);

        if (sheduleSel === "d") {
            dayID = this.week.indexOf(id.split(".")[4]);
        } else {
            const modWeekday = id.split(".")[4];

            //erase the number 2
            dayID = this.week.indexOf(modWeekday.substring(0, modWeekday.length - 1));
        }

        try {
            if (valID === 2) {
                // changed the border cut
                sval = valID === 2 && val === true ? 1 : 0;
            } else if (valID === 0) {
                // changed the start time
                const h = val.split(":")[0];
                const m = val.split(":")[1];
                this.log.debug(`h: ${h} m: ${m}`);
                if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
                    sval = val;
                } else {
                    this.log.error('Time out of range: e.g "10:00"');
                }
            } else if (valID === 1) {
                // changed the worktime
                if (val >= 0 && val <= 1440) {
                    sval = parseInt(val);
                } else {
                    this.log.error("Time out of range 0 min < time < 1440 min.");
                }
            } else {
                this.log.error("Something went wrong while setting new mower times");
            }
        } catch (e) {
            this.log.error(`Error while setting mower config: ${e}`);
        }
        if (sval !== undefined) {
            if (
                message[sheduleSel] == null ||
                message[sheduleSel][dayID] == null ||
                message[sheduleSel][dayID][valID] == null
            ) {
                this.log.warn("Something went wrong, please try again later");
                return;
            }
            message[sheduleSel][dayID][valID] = sval;
            this.log.debug(`Mowing time change at ${sheduleSel} to: ${JSON.stringify(message)}`);
            this.setState(`${mower.serial_number}.calendar.calJson_tosend`, {
                val: JSON.stringify(message),
                ack: true,
            });
        }
        this.log.debug(`test cfg: ${dayID} valID: ${valID} val: ${val} sval: ${sval}`);
    }

    /**
     * @param {string} id
     * @param {any} value
     * @param {any} mower
     */
    changeMowerArea(id, value, mower) {
        const val = value;

        if (
            !mower ||
            mower.last_status == null ||
            !mower.last_status.payload ||
            mower.last_status.payload.cfg == null
        ) {
            // check if config exist
            this.log.warn(
                `Cant send command because no Configdata from cloud exist please try again later. last message: ${JSON.stringify(
                    mower,
                )}`,
            );
            return;
        }

        const message = mower.last_status.payload.cfg.mz; // set actual values
        const areaID = Number(id.split("_").pop());

        try {
            if (!isNaN(val) && val >= 0 && val <= 500) {
                message[areaID] = val;
                this.sendMessage(`{"mz":${JSON.stringify(message)}}`, mower.serial_number, id);
                this.log.debug(`Change Area ${areaID} : ${JSON.stringify(message)}`);
            } else {
                this.log.warn("Area Value ist not correct, please type in a val between 0 and 500");
                this.setState(`${mower.serial_number}.areas.area_${areaID}`, {
                    val:
                        mower.last_status.payload.cfg.mz && mower.last_status.payload.cfg.mz[areaID]
                            ? mower.last_status.payload.cfg.mz[areaID]
                            : 0,
                    ack: true,
                });
            }
        } catch (e) {
            this.log.error(`Error while setting mower areas: ${e}`);
        }
    }

    /**
     * @param {string} id
     * @param {any} value
     * @param {any} mower
     */
    sendPartyModus(id, value, mower) {
        if (this.deviceType[mower.serial_number] === "vision" || this.deviceType[mower.serial_number] === "cloud") {
            const val = value ? 0 : 1;
            this.sendMessage(`{"sc":{ "enabled":${val}}}`, mower.serial_number, id);
        } else if (value) {
            this.sendMessage('{"sc":{ "m":2, "distm": 0}}', mower.serial_number, id);
        } else {
            this.sendMessage('{"sc":{ "m":1, "distm": 0}}', mower.serial_number, id);
        }
        if (this.partyModusTimer[mower.serial_number]) {
            this.clearInterval(this.partyModusTimer[mower.serial_number]);
            this.partyModusTimer[mower.serial_number] = null;
            this.partyModusTimerCounter[mower.serial_number] = 0;
        }
    }

    /**
     * @param {string} id
     * @param {any} value
     * @param {any} mower
     */
    sendPartyModusTimer(id, value, mower) {
        if (value < 0 || value > 1440) {
            this.log.warn(`Only between 30 and 60 are allowed!`);
            return;
        }
        const data = mower.last_status.payload;
        if (!data.cfg && data.cfg.sc && data.cfg.sc.m != null) {
            if (!data.cfg && data.cfg.sc && data.cfg.sc.m == 2) {
                this.log.warn(`Please deactivate Party Mode first!`);
                return;
            }
        }
        this.sendMessage(`{"sc":{ "m":0, "distm": ${value}}}`, mower.serial_number, id);
        this.setState(id, {
            val: value,
            ack: true,
        });
        this.sendPartyModusTimerInterval(value, mower);
    }

    /**
     * @param {any} value
     * @param {any} mower
     */
    sendPartyModusTimerInterval(value, mower) {
        this.partyModusTimerCounter[mower.serial_number] &&
            this.clearInterval(this.partyModusTimer[mower.serial_number]);
        this.log.info(`Start Party Modus Timer with ${value} minutes`);
        this.partyModusTimerCounter[mower.serial_number] = value;
        this.partyModusTimer[mower.serial_number] = this.setInterval(async () => {
            this.setState(`${mower.serial_number}.mower.partyModusTimer`, {
                val: this.partyModusTimerCounter[mower.serial_number],
                ack: true,
            });
            if (this.partyModusTimerCounter[mower.serial_number] === 0) {
                this.clearInterval(this.partyModusTimer[mower.serial_number]);
                this.partyModusTimer[mower.serial_number] = null;
                this.partyModusTimerCounter[mower.serial_number] = 0;
                return;
            }
            --this.partyModusTimerCounter[mower.serial_number];
        }, 60 * 1000);
    }

    /**
     * @param {string} id
     * @param {any} value
     * @param {object} mower
     */
    startSequences(id, value, mower) {
        if (mower.last_status.payload.cfg == null) {
            // check if config exist
            this.log.warn(
                `Cant send command because no Configdata from cloud exist please try again later. last message: ${JSON.stringify(
                    mower.last_status.payload,
                )}`,
            );
            return;
        }

        // const message = mower.last_status.payload.cfg.mz; // set aktual values
        let seq = [];
        try {
            seq = JSON.parse(value);
        } catch {
            try {
                seq = JSON.parse(`[${value}]`);
            } catch (e) {
                this.log.error(`Error while setting start sequence: ${e}`);
            }
        }

        try {
            for (let i = 0; i < 10; i++) {
                if (seq[i] != undefined) {
                    if (isNaN(seq[i]) || seq[i] < 0 || seq[i] > 3) {
                        seq[i] = 0;
                        this.log.error(`Wrong start sequence, set val ${i} to 0`);
                    }
                } else {
                    seq[i] = 0;
                    this.log.warn("Array ist too short, filling up with start point 0");
                }
            }
            this.sendMessage(`{"mzv":${JSON.stringify(seq)}}`, mower.serial_number, id);
            this.log.debug(`new Array is: ${JSON.stringify(seq)}`);
        } catch (e) {
            this.log.error(`Error while setting start sequence: ${e}`);
        }
    }

    /**
     * @param {string} id
     * @param {any} value
     * @param {object} mower
     */
    mowTimeEx(id, value, mower) {
        const val = value;

        if (
            !mower.last_status ||
            !mower.last_status.payload ||
            !mower.last_status.payload.cfg ||
            !mower.last_status.payload.cfg.sc
        ) {
            // check if config exist
            this.log.warn(
                `Cant send command because cfg.sc is missing from cloud exist please try again later. last message: ${JSON.stringify(
                    mower.last_status,
                )}`,
            );
            return;
        }

        const message = mower.last_status.payload.cfg.sc; // set aktual values
        this.log.debug(`MowerTimeExtend JSON : ${JSON.stringify(message)}`);

        //hotfix 030620
        message && delete message.ots;
        if (val % 10 != 0) {
            this.log.warn(`MowerTimeExtend only in 10 second increments!`);
            return;
        }
        if (!isNaN(val) && val >= -100 && val <= 100) {
            message.p = val;
            this.sendMessage(`{"sc":${JSON.stringify(message)}}`, mower.serial_number, id);
            this.log.debug(`MowerTimeExtend set to : ${message.p}`);
        } else {
            this.log.error("MowerTimeExtend must be a value between -100 and 100");
        }
    }

    /**
     * @param {string} id
     * @param {any} value
     * @param {object} mower
     */
    edgeCutting(id, value, mower) {
        const val = value;
        this.setState(id, {
            val: false,
            ack: true,
        });
        if (
            !mower ||
            !mower.last_status ||
            !mower.last_status.payload ||
            !mower.last_status.payload.cfg ||
            (!mower.last_status.payload.cfg.sc && !mower.last_status.payload.cfg.cut)
        ) {
            // check if config exist
            this.log.warn(
                `Cant send command because cfg.sc is missing from cloud exist please try again later. last message: ${JSON.stringify(
                    mower,
                )}`,
            );
            return;
        }

        if (
            val === true &&
            mower.last_status &&
            mower.last_status.payload &&
            mower.last_status.payload.cfg &&
            mower.last_status.payload.cfg.sc &&
            mower.last_status.payload.cfg.cut &&
            mower.last_status.payload.cfg.cut.b === 0
        ) {
            this.modules[mower.serial_number].edgeCut = true;
            //this.sendMessage('{"cut":{"b":1,"z":[],"bd": 100,"ob": 1}}', mower.serial_number, id);
            this.sendMessage('{"cmd":101}', mower.serial_number, id);
        } else if (
            val === true &&
            mower.last_status &&
            mower.last_status.payload &&
            mower.last_status.payload.cfg &&
            mower.last_status.payload.cfg.sc &&
            mower.last_status.payload.cfg.sc.ots == null
        ) {
            this.modules[mower.serial_number].edgeCut = true;
            this.sendMessage('{"cmd":4}', mower.serial_number, id); // starte ZoneTraining
        } else if (
            val === true &&
            mower.last_status &&
            mower.last_status.payload &&
            mower.last_status.payload.cfg &&
            mower.last_status.payload.cfg.sc &&
            mower.last_status.payload.cfg.sc.ots
        ) {
            this.sendMessage('{"sc":{"ots":{"bc":1,"wtm":0}}}', mower.serial_number, id);
        } else {
            this.log.warn("EdgeCutting is not possible");
        }
    }

    async sendCommand(value, mower, id) {
        const val = value;
        if (val < 0 || val > 104) {
            this.log.info(`Sending cmd:${val} is not allowed.`);
            return;
        }
        this.log.debug(`Send cmd:${val}`);
        this.setState(`${mower.serial_number}.mower.sendCommand`, {
            ack: true,
        });
        this.sendMessage(`{"cmd":${val}}`, mower.serial_number, id);
    }

    async cleanOldVersion(serial) {
        if (this.version == null) {
            this.version = "";
        }
        const cleanOldVersion = await this.getObjectAsync(`${this.name}.${this.instance}.${serial}.oldVersionCleaned`);

        if (!cleanOldVersion) {
            this.log.info("Please wait a few minutes.... clean old version");
            await this.delForeignObjectAsync(`${this.name}.${this.instance}.${serial}.rawMqtt`, {
                recursive: true,
            });
            await this.delForeignObjectAsync(`${this.name}.${this.instance}.${serial}.weather`, {
                recursive: true,
            });
            this.log.info("Done with cleaning");
        } else {
            try {
                //Preparation for next Version
                let oldVersion = "2.0.1";
                const oldVerState = await this.getStateAsync(`${serial}.oldVersionCleaned`);
                if (oldVerState && oldVerState.val) {
                    oldVersion = oldVerState.val.toString();
                }

                if (this.version > oldVersion && oldVersion <= "2.3.1") {
                    let checking;
                    checking = await this.getObjectAsync(`${serial}.mower.actualArea`);
                    if (checking) {
                        await this.delObjectAsync(`${serial}.mower.actualArea`);
                        this.log.info(`Delete object ${serial}.mower.actualArea`);
                    }
                    checking = await this.getObjectAsync(`${serial}.mower.actualAreaIndicator`);
                    if (checking) {
                        await this.delObjectAsync(`${serial}.mower.actualAreaIndicator`);
                        this.log.info(`Delete object ${serial}.mower.actualAreaIndicator`);
                    }
                    checking = await this.getObjectAsync(`${serial}.mower.zoneKeeper`);
                    if (checking) {
                        await this.delObjectAsync(`${serial}.mower.zoneKeeper`);
                        this.log.info(`Delete object ${serial}.mower.zoneKeeper`);
                    }
                }
                if (this.version > oldVersion && oldVersion <= "2.3.4") {
                    this.log.info(`VISION! Cleanup calendar and areas channel!!`);
                    if (this.deviceType[serial] === "vision") {
                        await this.delForeignObjectAsync(`${this.name}.${this.instance}.${serial}.calendar`, {
                            recursive: true,
                        });
                        await this.delForeignObjectAsync(`${this.name}.${this.instance}.${serial}.areas`, {
                            recursive: true,
                        });
                    }
                }
                if (this.version > oldVersion && oldVersion <= "3.3.0") {
                    this.log.info(`VISION CLOUD CLEAN UP!`);
                    if (this.deviceType[serial] === "cloud") {
                        await this.delForeignObjectAsync(`${this.name}.${this.instance}.${serial}`, {
                            recursive: true,
                        });
                    }
                }
            } catch (e) {
                this.log.info(`cleanOldVersion: ${e}`);
            }
        }
        const common = {
            name: {
                en: "Version check",
                de: "Versionskontrolle",
                ru: "Проверка версии",
                pt: "Verificação da versão",
                nl: "Versie controle",
                fr: "Vérification de la version",
                it: "Controllo della versione",
                es: "Verificación de la versión",
                pl: "Kontrola",
                uk: "Перевірка версій",
                "zh-cn": "检查",
            },
            type: "string",
            role: "info.firmware",
            write: false,
            read: true,
        };
        await this.createDataPoint(`${serial}.oldVersionCleaned`, common, "state");
        await this.setState(`${serial}.oldVersionCleaned`, {
            val: this.version,
            ack: true,
        });
    }

    convertRetryAfter(inputSeconds) {
        try {
            const days = Math.floor(inputSeconds / (60 * 60 * 24));
            const hours = Math.floor((inputSeconds % (60 * 60 * 24)) / (60 * 60));
            const minutes = Math.floor(((inputSeconds % (60 * 60 * 24)) % (60 * 60)) / 60);
            const seconds = Math.floor(((inputSeconds % (60 * 60 * 24)) % (60 * 60)) % 60);
            let day = "";
            if (days > 0) {
                day = `${days}d - `;
            }
            return (
                day +
                [hours, minutes, seconds]
                    .map(v => (v < 10 ? `0${v}` : v))
                    .filter((v, i) => v !== "00" || i > 0)
                    .join(":")
            );
        } catch {
            return 0;
        }
    }

    getWeek() {
        const target = new Date();
        const getDay = target.getDay();
        const dayNr = (target.getDay() + 6) % 7;
        target.setDate(target.getDate() - dayNr + 3);
        const jan4 = new Date(target.getFullYear(), 0, 4);
        const dayDiff = (target.getTime() - jan4.getTime()) / 86400000;
        if (new Date(target.getFullYear(), 0, 1).getDay() < 5) {
            return `${1 + Math.ceil(dayDiff / 7)}-${getDay}`;
        }
        return `${Math.ceil(dayDiff / 7)}-${getDay}`;
    }
}

if (require.main !== module) {
    // Export the constructor in compact mode
    /**
     * @param {Partial<utils.AdapterOptions>} [options={}]
     */
    module.exports = options => new Worx(options);
} else {
    // otherwise start the instance directly
    new Worx();
}
