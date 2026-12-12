"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ALLOWED_SCHOOL_ID_TYPES = [
    "Current School Identity Card",
    "School-Issued Student ID",
    "School Enrollment / Identity Document"
];

const DISALLOWED_ID_KEYWORDS = [
    "aadhaar", "aadhar", "uidai", "pan card", "passport", "driving license",
    "driver license", "voter id", "epic", "ration card", "govt id", "government id",
    "national id", "ssn"
];

const DEFAULT_SETTINGS = {
    campusName: "HAL IISc Challakere Campus",
    generalFreeQuotaPerDay: 100,
    generalPriceAfterQuota: 10,
    schoolStudentPrice: 0,
    schoolIdRequired: true,
    schoolStudentVerificationRequired: true,
    maxPhysicalCapacityPerDay: 300,
    maxSchoolGroupSize: 60,
    teacherPricingMode: "normal",
    teacherCustomPrice: 10,
    schoolGroupApprovalMode: "auto_within_capacity",
    allowSchoolGroupExtraCapacity: false,
    schoolGroupExtraCapacityLimit: 50,
    allowGroupCsvUpload: true,
    studentIdRetentionDays: 30,
    currencySymbol: "₹"
};

const TMP_DB_PATH = "/tmp/cvb_db.json";
const REPO_DB_PATH = path.join(process.cwd(), "data", "db.json");
const KV_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
const KV_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
const AUTH_SECRET = process.env.AUTH_SECRET || "hal-iisc-challakere-default-secret";

function sha256Hex(str) {
    return crypto.createHash("sha256").update(String(str || "")).digest("hex");
}

function signToken(payload) {
    const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const sig = crypto.createHmac("sha256", AUTH_SECRET).update(data).digest("base64url");
    return `${data}.${sig}`;
}

function verifyToken(token) {
    if (!token || !token.includes(".")) return null;
    const [data, sig] = token.split(".");
    const expected = crypto.createHmac("sha256", AUTH_SECRET).update(data).digest("base64url");
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    try {
        const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
        if (!parsed.exp || Date.now() > parsed.exp) return null;
        return parsed;
    } catch {
        return null;
    }
}

function getAuthSession(req) {
    let tok = req.headers["x-auth-token"] || "";
    if (!tok && req.headers.authorization && req.headers.authorization.startsWith("Bearer ")) {
        tok = req.headers.authorization.slice(7).trim();
    }
    return verifyToken(tok);
}

async function loadDb() {
    if (KV_URL && KV_TOKEN) {
        try {
            const res = await fetch(`${KV_URL}/get/cvb_db`, {
                headers: { Authorization: `Bearer ${KV_TOKEN}` }
            });
            const json = await res.json();
            if (json && json.result) {
                return JSON.parse(json.result);
            }
        } catch (err) {
            console.warn("KV load fallback:", err.message);
        }
    }

    if (fs.existsSync(TMP_DB_PATH)) {
        try {
            return JSON.parse(fs.readFileSync(TMP_DB_PATH, "utf8"));
        } catch {}
    }
    if (fs.existsSync(REPO_DB_PATH)) {
        try {
            const seed = JSON.parse(fs.readFileSync(REPO_DB_PATH, "utf8"));
            fs.writeFileSync(TMP_DB_PATH, JSON.stringify(seed));
            return seed;
        } catch {}
    }
    return { settings: { ...DEFAULT_SETTINGS }, bookings: [], auditLogs: [] };
}

async function saveDb(db) {
    const raw = JSON.stringify(db);
    try {
        fs.writeFileSync(TMP_DB_PATH, raw);
    } catch {}
    if (KV_URL && KV_TOKEN) {
        await fetch(`${KV_URL}/set/cvb_db`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${KV_TOKEN}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify(raw)
        });
    }
}

function addAuditLog(db, actor, action, details) {
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
        timestamp: new Date().toISOString(),
        actor,
        action,
        details
    });
    if (db.auditLogs.length > 200) db.auditLogs.length = 200;
}

function maskId(val) {
    if (!val) return "";
    const t = String(val).trim();
    if (t.length <= 4) return "****";
    return "*".repeat(t.length - 4) + t.slice(-4);
}

function isDisallowedGovtId(idType, idRef) {
    const combined = `${idType || ""} ${idRef || ""}`.toLowerCase();
    return DISALLOWED_ID_KEYWORDS.some((kw) => combined.includes(kw));
}

function getBookingPeopleCount(b) {
    return (Number(b.generalCount) || 0) +
        (Number(b.collegeCount) || 0) +
        (Number(b.otherCount) || 0) +
        (Number(b.schoolStudentCount) || 0) +
        (Number(b.teacherAdultCount) || 0);
}

function getDateStats(db, visitDate) {
    const s = db.settings || DEFAULT_SETTINGS;
    let occupiedPhysical = 0;
    let usedGeneralQuota = 0;
    let confirmedSchoolStudents = 0;
    let pendingSpecialSpaces = 0;
    let approvedExtraCapacity = 0;

    for (const b of db.bookings || []) {
        if (b.visitDate !== visitDate) continue;
        if (b.status === "CANCELLED" || b.status === "REJECTED") continue;
        if (b.approvalStatus === "PENDING_SPECIAL_CAPACITY" || b.approvalStatus === "REJECTED") {
            pendingSpecialSpaces += getBookingPeopleCount(b);
            continue;
        }
        const people = getBookingPeopleCount(b);
        occupiedPhysical += people;
        if (b.specialCapacityApproved) {
            approvedExtraCapacity += Number(b.extraSpacesApproved) || 0;
        }
        const nonSchool = (Number(b.generalCount) || 0) + (Number(b.collegeCount) || 0) + (Number(b.otherCount) || 0);
        const teachers = Number(b.teacherAdultCount) || 0;
        usedGeneralQuota += s.teacherPricingMode === "normal" ? nonSchool + teachers : nonSchool;
        confirmedSchoolStudents += Number(b.schoolStudentCount) || 0;
    }

    const maxCap = Number(s.maxPhysicalCapacityPerDay) || 300;
    const effectiveCap = maxCap + approvedExtraCapacity;
    const remainingPhysical = Math.max(0, effectiveCap - occupiedPhysical);
    const generalFreeQuota = Number(s.generalFreeQuotaPerDay) || 0;
    const remainingGeneralFree = Math.max(0, generalFreeQuota - usedGeneralQuota);

    return {
        visitDate,
        maxPhysicalCapacity: maxCap,
        effectivePhysicalCapacity: effectiveCap,
        occupiedPhysical,
        remainingPhysical,
        generalFreeQuotaPerDay: generalFreeQuota,
        usedGeneralQuota,
        remainingGeneralFreeQuota: remainingGeneralFree,
        confirmedSchoolStudents,
        pendingSpecialSpaces
    };
}

function calculateBookingQuote(db, payload) {
    const s = db.settings || DEFAULT_SETTINGS;
    const visitDate = payload.visitDate || new Date().toISOString().slice(0, 10);
    const stats = getDateStats(db, visitDate);
    const bookingType = payload.bookingType || "INDIVIDUAL";

    const generalCount = Math.max(0, parseInt(payload.generalCount || 0, 10));
    const collegeCount = Math.max(0, parseInt(payload.collegeCount || 0, 10));
    const otherCount = Math.max(0, parseInt(payload.otherCount || 0, 10));
    const teacherCount = Math.max(0, parseInt(payload.teacherAdultCount || 0, 10));
    const students = Array.isArray(payload.students) ? payload.students : [];

    let schoolStudentCount = Math.max(0, parseInt(payload.schoolStudentCount || 0, 10));
    if (students.length > 0 && schoolStudentCount === 0) {
        schoolStudentCount = students.length;
    }

    let verifiedStudents = 0, pendingStudents = 0, rejectedStudents = 0, expiredStudents = 0, correctionStudents = 0;
    if (students.length > 0) {
        for (const st of students) {
            const vs = String(st.verificationStatus || (s.schoolStudentVerificationRequired ? "PENDING VERIFICATION" : "VERIFIED")).toUpperCase();
            if (vs === "VERIFIED") verifiedStudents++;
            else if (vs === "REJECTED") rejectedStudents++;
            else if (vs === "EXPIRED") expiredStudents++;
            else if (vs === "CORRECTION REQUESTED") correctionStudents++;
            else pendingStudents++;
        }
    } else if (s.schoolStudentVerificationRequired) {
        pendingStudents = schoolStudentCount;
    } else {
        verifiedStudents = schoolStudentCount;
    }

    const nonSchoolVisitors = generalCount + collegeCount + otherCount;
    const teacherMode = s.teacherPricingMode || "normal";
    const generalPoolVisitors = teacherMode === "normal" ? nonSchoolVisitors + teacherCount : nonSchoolVisitors;

    const generalFreeCount = Math.min(generalPoolVisitors, stats.remainingGeneralFreeQuota);
    const generalPaidCount = Math.max(0, generalPoolVisitors - generalFreeCount);
    const unitPrice = Number(s.generalPriceAfterQuota) || 0;
    const generalAmount = generalPaidCount * unitPrice;

    let teacherAmount = 0;
    let teacherPricingLabel = "Follows normal visitor quota/pricing";
    if (teacherMode === "exempt_free") {
        teacherAmount = 0;
        teacherPricingLabel = "School-group teacher exemption (FREE)";
    } else if (teacherMode === "custom_rate") {
        const rate = Number(s.teacherCustomPrice) || 0;
        teacherAmount = teacherCount * rate;
        teacherPricingLabel = `Configured teacher rate (${s.currencySymbol || "₹"}${rate}/person)`;
    }

    const schoolStudentUnitPrice = Number(s.schoolStudentPrice) || 0;
    const verifiedSchoolAmount = verifiedStudents * schoolStudentUnitPrice;
    const totalAmount = generalAmount + teacherAmount + verifiedSchoolAmount;

    const totalRequestedPeople = nonSchoolVisitors + schoolStudentCount + teacherCount;
    const capacityExceeded = totalRequestedPeople > stats.remainingPhysical;
    let capacityMessage = "";
    let canRequestSpecialCapacity = false;

    if (capacityExceeded) {
        const rem = stats.remainingPhysical;
        capacityMessage = `Only ${rem} visitor ${rem === 1 ? "space" : "spaces"} remain for this date.`;
        if (bookingType === "SCHOOL_GROUP" && s.allowSchoolGroupExtraCapacity) {
            const overflow = totalRequestedPeople - rem;
            if (overflow <= (Number(s.schoolGroupExtraCapacityLimit) || 0)) {
                canRequestSpecialCapacity = true;
            }
        }
    }

    const groupSizeExceeded = bookingType === "SCHOOL_GROUP" && schoolStudentCount > (Number(s.maxSchoolGroupSize) || 60);
    const groupSizeMessage = groupSizeExceeded
        ? `School group size (${schoolStudentCount}) exceeds configured maximum of ${s.maxSchoolGroupSize} students per booking.`
        : "";

    const hasVerificationFailure = rejectedStudents > 0 || expiredStudents > 0 || correctionStudents > 0;
    return {
        visitDate,
        bookingType,
        totalRequestedPeople,
        nonSchoolVisitors,
        generalCount,
        collegeCount,
        otherCount,
        schoolStudentCount,
        teacherAdultCount: teacherCount,
        verifiedStudents,
        pendingStudents,
        rejectedStudents,
        expiredStudents,
        correctionStudents,
        generalFreeCount,
        generalPaidCount,
        generalUnitPrice: unitPrice,
        generalAmount,
        teacherAmount,
        teacherPricingMode: teacherMode,
        teacherPricingLabel,
        schoolStudentUnitPrice,
        schoolStudentAmount: verifiedSchoolAmount,
        totalAmount,
        currencySymbol: s.currencySymbol || "₹",
        dateStats: stats,
        capacityExceeded,
        capacityMessage,
        canRequestSpecialCapacity,
        groupSizeExceeded,
        groupSizeMessage,
        hasVerificationFailure,
        verificationNotice: hasVerificationFailure ? "School student eligibility could not be verified. Please contact the administrator." : ""
    };
}

function sanitizeBookingForPublic(b, includeMaskedStudents = true) {
    const studentsOut = includeMaskedStudents
        ? (b.students || []).map((st) => ({
            studentId: st.studentId,
            qrToken: st.qrToken,
            fullName: st.fullName,
            classGrade: st.classGrade,
            schoolName: st.schoolName,
            schoolLocation: st.schoolLocation,
            schoolIdType: st.schoolIdType,
            schoolIdMasked: st.idPurged ? "[PURGED]" : maskId(st.schoolIdRef),
            accompanyingAdultName: st.accompanyingAdultName,
            verificationStatus: st.verificationStatus,
            correctionNote: st.correctionNote,
            idPurged: Boolean(st.idPurged),
            checkInStatus: st.checkInStatus
        }))
        : [];

    return {
        bookingId: b.bookingId,
        qrToken: b.qrToken,
        bookingType: b.bookingType,
        visitorCategory: b.visitorCategory,
        visitDate: b.visitDate,
        timeSlot: b.timeSlot,
        contactName: b.contactName,
        generalCount: Number(b.generalCount) || 0,
        collegeCount: Number(b.collegeCount) || 0,
        otherCount: Number(b.otherCount) || 0,
        schoolStudentCount: Number(b.schoolStudentCount) || 0,
        teacherAdultCount: Number(b.teacherAdultCount) || 0,
        schoolDetails: b.schoolDetails || null,
        students: studentsOut,
        status: b.status,
        approvalStatus: b.approvalStatus,
        specialCapacityApproved: Boolean(b.specialCapacityApproved),
        extraSpacesApproved: Number(b.extraSpacesApproved) || 0,
        checkInStatus: b.checkInStatus,
        checkedInAt: b.checkedInAt || null,
        checkedOutAt: b.checkedOutAt || null,
        pricing: b.pricing,
        createdAt: b.createdAt,
        updatedAt: b.updatedAt
    };
}

function getGroupVerificationSummary(b) {
    const list = b.students || [];
    if (list.length === 0) {
        return (Number(b.schoolStudentCount) || 0) === 0 ? "NOT_APPLICABLE" : "PENDING VERIFICATION";
    }
    const verified = list.filter((s) => s.verificationStatus === "VERIFIED").length;
    const rejected = list.filter((s) => ["REJECTED", "EXPIRED", "CORRECTION REQUESTED"].includes(s.verificationStatus)).length;
    const pending = list.filter((s) => s.verificationStatus === "PENDING VERIFICATION").length;
    if (verified === list.length) return `ALL VERIFIED (${verified}/${list.length})`;
    if (rejected > 0) return `ACTION REQUIRED (${verified} Verified, ${rejected} Unverified/Rejected, ${pending} Pending)`;
    return `PENDING VERIFICATION (${verified}/${list.length} Verified)`;
}

function recalculateBookingPricing(db, booking) {
    const origStatus = booking.status;
    booking.status = "CANCELLED";
    const quote = calculateBookingQuote(db, booking);
    booking.status = origStatus;
    booking.pricing = {
        generalFreeCount: quote.generalFreeCount,
        generalPaidCount: quote.generalPaidCount,
        generalAmount: quote.generalAmount,
        teacherAmount: quote.teacherAmount,
        schoolStudentFreeCount: quote.verifiedStudents,
        schoolStudentAmount: quote.schoolStudentAmount,
        totalAmount: quote.totalAmount
    };
}

function findValidUser(db, username, password) {
    const envAdminUser = process.env.ADMIN_USERNAME || "";
    const envAdminPass = process.env.ADMIN_PASSWORD || "";
    const envStaffUser = process.env.STAFF_USERNAME || "";
    const envStaffPass = process.env.STAFF_PASSWORD || "";

    if (envAdminUser && envAdminPass && username === envAdminUser && password === envAdminPass) {
        return { username: envAdminUser, role: "admin", name: "Campus Administrator" };
    }
    if (envStaffUser && envStaffPass && username === envStaffUser && password === envStaffPass) {
        return { username: envStaffUser, role: "staff", name: "Entry Gate Staff" };
    }

    const dbUsers = db.users || [];
    const hash = sha256Hex(password);
    for (const u of dbUsers) {
        if (u.username === username && u.passwordHash === hash) {
            return { username: u.username, role: u.role, name: u.name };
        }
    }
    const overriddenRoles = new Set(dbUsers.map((u) => u.role));
    const defaults = [
        { username: "admin", password: "admin123", role: "admin", name: "Campus Administrator" },
        { username: "staff", password: "staff123", role: "staff", name: "Entry Gate Staff" }
    ];
    return defaults.find((d) => !overriddenRoles.has(d.role) && d.username === username && d.password === password) || null;
}

async function readJsonBody(req) {
    if (req.body && typeof req.body === "object") return req.body;
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const text = Buffer.concat(chunks).toString("utf8");
    if (!text.trim()) return null;
    return JSON.parse(text);
}

function send(res, status, data) {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify(data));
}

module.exports = async function handler(req, res) {
    try {
        const method = (req.method || "GET").toUpperCase();
        const urlObj = new URL(req.url, "http://localhost");
        const pathname = urlObj.pathname.replace(/\/+$/, "") || "/";

        if (pathname === "/api/health" && method === "GET") {
            return send(res, 200, { ok: true, serverTime: new Date().toISOString() });
        }

        if (pathname === "/api/config" && method === "GET") {
            const db = await loadDb();
            return send(res, 200, {
                settings: db.settings || DEFAULT_SETTINGS,
                visitorCategories: ["General Visitor", "School Student", "College/University Student", "Other"],
                allowedSchoolIdTypes: ALLOWED_SCHOOL_ID_TYPES,
                verificationStatuses: ["PENDING VERIFICATION", "VERIFIED", "REJECTED", "EXPIRED"],
                timeSlots: [
                    "09:30 AM - 11:30 AM",
                    "11:00 AM - 01:30 PM",
                    "02:00 PM - 04:00 PM",
                    "03:30 PM - 05:30 PM"
                ]
            });
        }

        if (pathname === "/api/availability" && method === "GET") {
            const db = await loadDb();
            const qDate = urlObj.searchParams.get("date") || new Date().toISOString().slice(0, 10);
            return send(res, 200, getDateStats(db, qDate));
        }

        if (pathname === "/api/quote" && method === "POST") {
            const db = await loadDb();
            const body = await readJsonBody(req);
            if (!body) return send(res, 400, { error: "Invalid JSON payload." });
            return send(res, 200, calculateBookingQuote(db, body));
        }

        if (pathname === "/api/bookings" && method === "POST") {
            const db = await loadDb();
            const body = await readJsonBody(req);
            if (!body) return send(res, 400, { error: "Invalid booking payload." });
            const settings = db.settings || DEFAULT_SETTINGS;

            if (!body.visitDate || !body.timeSlot) {
                return send(res, 400, { error: "Visit date and time slot are required." });
            }
            const bookingType = body.bookingType || "INDIVIDUAL";
            const visitorCategory = body.visitorCategory || (bookingType === "SCHOOL_GROUP" ? "School Student" : "General Visitor");
            if (!body.contactName || !body.contactMobile) {
                return send(res, 400, { error: "Contact name and mobile number are required." });
            }

            const studentsIn = Array.isArray(body.students) ? body.students : [];
            if (bookingType === "SCHOOL_GROUP") {
                const sd = body.schoolDetails;
                if (!sd || !sd.schoolName || !sd.schoolAddress || !sd.schoolContact || !sd.schoolEmail || !sd.teacherName || !sd.teacherMobile || !sd.purposeOfVisit) {
                    return send(res, 400, { error: "School Group Visits require complete School Details." });
                }
                if ((Number(body.schoolStudentCount) || 0) <= 0 && studentsIn.length <= 0) {
                    return send(res, 400, { error: "School Group Visit must include at least 1 school student." });
                }
                if (settings.schoolIdRequired && studentsIn.length < (Number(body.schoolStudentCount) || 0)) {
                    return send(res, 400, { error: `Please add verification entries for all ${body.schoolStudentCount} school students.` });
                }
            } else if ((Number(body.schoolStudentCount) || 0) > 0 && studentsIn.length < Number(body.schoolStudentCount)) {
                return send(res, 400, { error: `Please provide verification details for each school student (${body.schoolStudentCount}).` });
            }

            if (body.usedCsvUpload && !settings.allowGroupCsvUpload) {
                return send(res, 403, { error: "Structured CSV/Excel student list upload is currently disabled by the administrator." });
            }

            for (const st of studentsIn) {
                if (!st.fullName || !st.classGrade) {
                    return send(res, 400, { error: "Every school student must include Student Full Name and Class/Grade." });
                }
                if (bookingType !== "SCHOOL_GROUP" && (!st.dobOrAge || !st.schoolName || !st.schoolLocation || !st.accompanyingAdultName || !st.accompanyingAdultMobile)) {
                    return send(res, 400, { error: "Individual school student bookings require DOB/Age, School Name, School Location, Class/Grade, and Accompanying Teacher/Adult details." });
                }
                if (settings.schoolIdRequired) {
                    if (!st.schoolIdType || !ALLOWED_SCHOOL_ID_TYPES.includes(st.schoolIdType)) {
                        return send(res, 400, { error: "Valid School ID Proof is required. Government IDs such as Aadhaar are NOT accepted." });
                    }
                    if (isDisallowedGovtId(st.schoolIdType, st.schoolIdRef)) {
                        return send(res, 400, { error: "Do NOT use Aadhaar or another government ID as proof of school student status." });
                    }
                    if (!st.schoolIdRef && !st.proofFileData && !st.proofFileName) {
                        return send(res, 400, { error: `Please provide a School ID/reference number or attach valid School ID Proof for ${st.fullName}.` });
                    }
                }
            }

            const quote = calculateBookingQuote(db, body);
            if (quote.totalRequestedPeople <= 0) {
                return send(res, 400, { error: "At least one visitor must be included in the booking." });
            }
            if (quote.groupSizeExceeded && settings.schoolGroupApprovalMode !== "admin_approval_required") {
                return send(res, 400, { error: quote.groupSizeMessage });
            }
            if (quote.capacityExceeded && !(bookingType === "SCHOOL_GROUP" && quote.canRequestSpecialCapacity && body.requestSpecialCapacity)) {
                return send(res, 409, {
                    error: quote.capacityMessage,
                    remainingSpaces: quote.dateStats.remainingPhysical,
                    canRequestSpecial: quote.canRequestSpecialCapacity
                });
            }

            const seq = (db.bookings || []).length + 1001;
            const rand = crypto.randomBytes(2).toString("hex").toUpperCase();
            const bookingId = `BK-2026-${seq}`;
            const qrToken = `QR-${bookingId}-${rand}`;

            const normalizedStudents = studentsIn.map((st, idx) => {
                const stuId = `STU-${seq}-${idx + 1}`;
                const sRand = crypto.randomBytes(2).toString("hex").toUpperCase().slice(0, 3);
                return {
                    studentId: stuId,
                    qrToken: `QR-${stuId}-${sRand}`,
                    fullName: st.fullName,
                    dobOrAge: st.dobOrAge || "",
                    schoolName: st.schoolName || (body.schoolDetails && body.schoolDetails.schoolName) || "",
                    schoolLocation: st.schoolLocation || (body.schoolDetails && body.schoolDetails.schoolAddress) || "",
                    classGrade: st.classGrade,
                    schoolIdType: st.schoolIdType,
                    schoolIdRef: st.schoolIdRef || "",
                    accompanyingAdultName: st.accompanyingAdultName || (body.schoolDetails && body.schoolDetails.teacherName) || "",
                    accompanyingAdultMobile: st.accompanyingAdultMobile || (body.schoolDetails && body.schoolDetails.teacherMobile) || "",
                    verificationStatus: settings.schoolStudentVerificationRequired ? "PENDING VERIFICATION" : "VERIFIED",
                    correctionNote: "",
                    proofFileName: st.proofFileName || "",
                    proofDataUrl: st.proofFileData ? String(st.proofFileData).slice(0, 250000) : "",
                    idPurged: false,
                    checkInStatus: "NOT_CHECKED_IN"
                };
            });

            let approvalStatus = "APPROVED";
            let status = "CONFIRMED";
            if (quote.capacityExceeded && body.requestSpecialCapacity) {
                approvalStatus = "PENDING_SPECIAL_CAPACITY";
                status = "PENDING_APPROVAL";
            } else if (bookingType === "SCHOOL_GROUP" && settings.schoolGroupApprovalMode === "admin_approval_required") {
                approvalStatus = "PENDING_ADMIN_APPROVAL";
                status = "PENDING_APPROVAL";
            }

            const now = new Date().toISOString();
            const newBooking = {
                bookingId,
                qrToken,
                bookingType,
                visitorCategory,
                visitDate: body.visitDate,
                timeSlot: body.timeSlot,
                contactName: body.contactName,
                contactMobile: body.contactMobile,
                contactEmail: body.contactEmail || "",
                generalCount: quote.generalCount,
                collegeCount: quote.collegeCount,
                otherCount: quote.otherCount,
                schoolStudentCount: quote.schoolStudentCount,
                teacherAdultCount: quote.teacherAdultCount,
                schoolDetails: body.schoolDetails || null,
                students: normalizedStudents,
                status,
                approvalStatus,
                specialCapacityApproved: false,
                extraSpacesApproved: 0,
                checkInStatus: "NOT_CHECKED_IN",
                checkedInAt: null,
                checkedOutAt: null,
                pricing: {
                    generalFreeCount: quote.generalFreeCount,
                    generalPaidCount: quote.generalPaidCount,
                    generalAmount: quote.generalAmount,
                    teacherAmount: quote.teacherAmount,
                    schoolStudentFreeCount: quote.verifiedStudents,
                    schoolStudentAmount: quote.schoolStudentAmount,
                    totalAmount: quote.totalAmount
                },
                createdAt: now,
                updatedAt: now
            };

            db.bookings = db.bookings || [];
            db.bookings.push(newBooking);
            addAuditLog(db, body.contactName, "BOOKING_CREATED", `${bookingId} (${bookingType}) for ${body.visitDate}`);
            await saveDb(db);

            return send(res, 201, { booking: sanitizeBookingForPublic(newBooking, true), quote });
        }

        if (pathname === "/api/bookings/lookup" && method === "GET") {
            const db = await loadDb();
            const bookingId = (urlObj.searchParams.get("bookingId") || "").trim();
            const contact = (urlObj.searchParams.get("contact") || "").trim().toLowerCase();
            if (!bookingId) return send(res, 400, { error: "Booking ID is required." });
            const found = (db.bookings || []).find((b) => b.bookingId === bookingId);
            if (!found) return send(res, 404, { error: "Booking not found." });
            if (contact) {
                const m = (found.contactMobile || "").trim().toLowerCase() === contact;
                const e = (found.contactEmail || "").trim().toLowerCase() === contact;
                const t = found.schoolDetails && (found.schoolDetails.teacherMobile || "").trim().toLowerCase() === contact;
                if (!m && !e && !t) return send(res, 403, { error: "Contact mobile or email does not match this booking." });
            }
            return send(res, 200, {
                booking: sanitizeBookingForPublic(found, true),
                quote: calculateBookingQuote(db, found)
            });
        }

        const corrMatch = pathname.match(/^\/api\/bookings\/([^/]+)\/correct$/);
        if (corrMatch && method === "PUT") {
            const db = await loadDb();
            const body = await readJsonBody(req);
            const booking = (db.bookings || []).find((b) => b.bookingId === corrMatch[1]);
            if (!booking) return send(res, 404, { error: "Booking not found." });
            if (!body || !body.studentId) return send(res, 400, { error: "Student ID and updated details are required." });
            const student = (booking.students || []).find((s) => s.studentId === body.studentId);
            if (!student) return send(res, 404, { error: "Student record not found." });

            if ((db.settings || DEFAULT_SETTINGS).schoolIdRequired) {
                if (!body.schoolIdType || !ALLOWED_SCHOOL_ID_TYPES.includes(body.schoolIdType)) {
                    return send(res, 400, { error: "Please select a valid School-issued ID proof type." });
                }
                if (isDisallowedGovtId(body.schoolIdType, body.schoolIdRef)) {
                    return send(res, 400, { error: "Do NOT use Aadhaar or another government ID as proof of school student status." });
                }
            }
            if (body.fullName) student.fullName = body.fullName;
            if (body.classGrade) student.classGrade = body.classGrade;
            if (body.schoolName) student.schoolName = body.schoolName;
            if (body.schoolIdType) student.schoolIdType = body.schoolIdType;
            if (body.schoolIdRef) student.schoolIdRef = body.schoolIdRef;
            if (body.proofFileData) {
                student.proofFileName = body.proofFileName || "proof";
                student.proofDataUrl = String(body.proofFileData).slice(0, 250000);
            }
            student.verificationStatus = "PENDING VERIFICATION";
            student.correctionNote = `Resubmitted by coordinator on ${new Date().toISOString().slice(0, 16)}`;
            booking.updatedAt = new Date().toISOString();
            recalculateBookingPricing(db, booking);
            addAuditLog(db, booking.contactName, "CORRECTION_RESUBMITTED", `Updated student ${student.fullName} in ${booking.bookingId}`);
            await saveDb(db);
            return send(res, 200, { message: "Student details updated and resubmitted for verification.", booking: sanitizeBookingForPublic(booking, true) });
        }

        // --- AUTH ---
        if (pathname === "/api/auth/login" && method === "POST") {
            const db = await loadDb();
            const body = await readJsonBody(req);
            if (!body) return send(res, 400, { error: "Username and password required." });
            const u = findValidUser(db, String(body.username || ""), String(body.password || ""));
            if (!u) return send(res, 401, { error: "Invalid username or password." });
            const token = signToken({ username: u.username, role: u.role, name: u.name, exp: Date.now() + 12 * 3600 * 1000 });
            return send(res, 200, { token, username: u.username, role: u.role, name: u.name });
        }

        if (pathname === "/api/auth/me" && method === "GET") {
            const sess = getAuthSession(req);
            if (!sess) return send(res, 401, { error: "Not authenticated." });
            return send(res, 200, { username: sess.username, role: sess.role, name: sess.name });
        }

        if (pathname === "/api/auth/logout" && method === "POST") {
            return send(res, 200, { ok: true });
        }

        // --- GATE STAFF ---
        if (pathname === "/api/gate/scan" && method === "GET") {
            const sess = getAuthSession(req);
            if (!sess) return send(res, 401, { error: "Staff or Admin login required." });
            const db = await loadDb();
            const q = (urlObj.searchParams.get("token") || "").trim();
            if (!q) return send(res, 400, { error: "QR token or Booking ID is required." });

            let matchedBooking = null, matchedStudent = null;
            for (const b of db.bookings || []) {
                if (b.qrToken === q || b.bookingId === q) { matchedBooking = b; break; }
                const st = (b.students || []).find((s) => s.qrToken === q);
                if (st) { matchedBooking = b; matchedStudent = st; break; }
            }
            if (!matchedBooking) return send(res, 404, { error: `No booking found for QR token '${q}'.` });

            const schoolName = (matchedBooking.schoolDetails && matchedBooking.schoolDetails.schoolName) || matchedBooking.visitorCategory;
            const teacherCoordinator = (matchedBooking.schoolDetails && matchedBooking.schoolDetails.teacherName) || matchedBooking.contactName;
            return send(res, 200, {
                scanType: matchedStudent ? "INDIVIDUAL_PASS" : "GROUP_OR_BOOKING_PASS",
                bookingId: matchedBooking.bookingId,
                qrToken: matchedBooking.qrToken,
                bookingType: matchedBooking.bookingType,
                schoolName,
                teacherCoordinator,
                numberOfStudents: Number(matchedBooking.schoolStudentCount) || 0,
                numberOfAdults: (Number(matchedBooking.teacherAdultCount) || 0) + (Number(matchedBooking.generalCount) || 0) + (Number(matchedBooking.collegeCount) || 0) + (Number(matchedBooking.otherCount) || 0),
                visitDate: matchedBooking.visitDate,
                timeSlot: matchedBooking.timeSlot,
                verificationStatus: getGroupVerificationSummary(matchedBooking),
                approvalStatus: matchedBooking.approvalStatus,
                checkInStatus: matchedBooking.checkInStatus,
                checkedInAt: matchedBooking.checkedInAt,
                checkedOutAt: matchedBooking.checkedOutAt,
                studentPass: matchedStudent ? {
                    studentId: matchedStudent.studentId,
                    fullName: matchedStudent.fullName,
                    classGrade: matchedStudent.classGrade,
                    verificationStatus: matchedStudent.verificationStatus,
                    checkInStatus: matchedStudent.checkInStatus
                } : null
            });
        }

        if (pathname === "/api/gate/checkin" && method === "POST") {
            const sess = getAuthSession(req);
            if (!sess) return send(res, 401, { error: "Staff or Admin login required." });
            const db = await loadDb();
            const body = await readJsonBody(req);
            const booking = (db.bookings || []).find((b) => b.bookingId === (body && body.bookingId));
            if (!booking) return send(res, 404, { error: "Booking not found." });
            if (booking.approvalStatus !== "APPROVED") return send(res, 409, { error: `Booking is not yet approved (${booking.approvalStatus}).` });
            const act = String(body.action || "").toUpperCase();
            const now = new Date().toISOString();
            if (act === "GROUP CHECKED IN" || act === "CHECK_IN") {
                booking.checkInStatus = "GROUP CHECKED IN";
                booking.checkedInAt = now;
                (booking.students || []).forEach((s) => { s.checkInStatus = "GROUP CHECKED IN"; });
            } else if (act === "GROUP CHECKED OUT" || act === "CHECK_OUT") {
                booking.checkInStatus = "GROUP CHECKED OUT";
                booking.checkedOutAt = now;
                (booking.students || []).forEach((s) => { s.checkInStatus = "GROUP CHECKED OUT"; });
            } else {
                return send(res, 400, { error: "Invalid check-in action." });
            }
            booking.updatedAt = now;
            addAuditLog(db, sess.username, "GATE_CHECKIN", `${booking.bookingId} -> ${booking.checkInStatus}`);
            await saveDb(db);
            return send(res, 200, { bookingId: booking.bookingId, checkInStatus: booking.checkInStatus, checkedInAt: booking.checkedInAt, checkedOutAt: booking.checkedOutAt });
        }

        // --- ADMIN ROUTES ---
        if (pathname.startsWith("/api/admin/")) {
            const sess = getAuthSession(req);
            if (!sess || sess.role !== "admin") return send(res, 403, { error: "Authorized administrator access required." });

            if (pathname === "/api/admin/overview" && method === "GET") {
                const db = await loadDb();
                const qDate = urlObj.searchParams.get("date") || new Date().toISOString().slice(0, 10);
                return send(res, 200, {
                    dateStats: getDateStats(db, qDate),
                    settings: db.settings || DEFAULT_SETTINGS,
                    bookings: (db.bookings || []).map((b) => sanitizeBookingForPublic(b, false)),
                    auditLogs: (db.auditLogs || []).slice(0, 30)
                });
            }

            if (pathname === "/api/admin/verifications" && method === "GET") {
                const db = await loadDb();
                const rows = [];
                for (const b of db.bookings || []) {
                    for (const st of b.students || []) {
                        rows.push({
                            bookingId: b.bookingId,
                            studentId: st.studentId,
                            schoolName: st.schoolName || (b.schoolDetails && b.schoolDetails.schoolName) || "-",
                            studentName: st.fullName,
                            classGrade: st.classGrade,
                            schoolIdType: st.schoolIdType,
                            schoolIdRef: st.idPurged ? "[PURGED]" : st.schoolIdRef,
                            visitDate: b.visitDate,
                            verificationStatus: st.verificationStatus,
                            correctionNote: st.correctionNote,
                            hasProofFile: Boolean(st.proofDataUrl),
                            proofFileName: st.proofFileName || ""
                        });
                    }
                }
                return send(res, 200, { verifications: rows });
            }

            if (pathname === "/api/admin/verifications/action" && method === "POST") {
                const db = await loadDb();
                const body = await readJsonBody(req);
                const booking = (db.bookings || []).find((b) => b.bookingId === (body && body.bookingId));
                if (!booking) return send(res, 404, { error: "Booking not found." });
                const student = (booking.students || []).find((s) => s.studentId === body.studentId);
                if (!student) return send(res, 404, { error: "Student not found." });
                const act = String(body.action || "").toUpperCase();
                const note = body.note || "";
                if (act === "VERIFY") {
                    student.verificationStatus = "VERIFIED";
                    student.correctionNote = note;
                } else if (act === "REJECT") {
                    student.verificationStatus = "REJECTED";
                    student.correctionNote = note || "School student eligibility could not be verified. Please contact the administrator.";
                } else if (act === "REQUEST CORRECTION" || act === "REQUEST_CORRECTION") {
                    student.verificationStatus = "REJECTED";
                    student.correctionNote = note ? `Correction requested: ${note}` : "Correction requested: Please upload valid school-issued student ID details.";
                } else if (act === "EXPIRE") {
                    student.verificationStatus = "EXPIRED";
                    student.correctionNote = note || "School ID document is expired.";
                } else {
                    return send(res, 400, { error: "Invalid verification action." });
                }
                booking.updatedAt = new Date().toISOString();
                recalculateBookingPricing(db, booking);
                addAuditLog(db, sess.username, `VERIFY_${act}`, `${student.fullName} (${booking.bookingId}) -> ${student.verificationStatus}`);
                await saveDb(db);
                return send(res, 200, { ok: true, bookingId: booking.bookingId, studentId: student.studentId, verificationStatus: student.verificationStatus, pricing: booking.pricing });
            }

            const proofMatch = pathname.match(/^\/api\/admin\/proof\/([^/]+)\/([^/]+)$/);
            if (proofMatch && method === "GET") {
                const db = await loadDb();
                const booking = (db.bookings || []).find((b) => b.bookingId === proofMatch[1]);
                const student = booking && (booking.students || []).find((s) => s.studentId === proofMatch[2]);
                if (!student || !student.proofDataUrl) return send(res, 404, { error: "Proof file not found." });
                const m = String(student.proofDataUrl).match(/^data:([^;]+);base64,(.+)$/);
                if (!m) return send(res, 404, { error: "Proof file format invalid." });
                res.statusCode = 200;
                res.setHeader("Content-Type", m[1]);
                return res.end(Buffer.from(m[2], "base64"));
            }

            if (pathname === "/api/admin/groups" && method === "GET") {
                const db = await loadDb();
                const groups = (db.bookings || []).filter((b) => b.bookingType === "SCHOOL_GROUP").map((b) => sanitizeBookingForPublic(b, false));
                return send(res, 200, { groups });
            }

            if (pathname === "/api/admin/groups/action" && method === "POST") {
                const db = await loadDb();
                const body = await readJsonBody(req);
                const booking = (db.bookings || []).find((b) => b.bookingId === (body && body.bookingId));
                if (!booking) return send(res, 404, { error: "Group booking not found." });
                const act = String(body.action || "").toUpperCase();
                if (act === "APPROVE") {
                    if (body.grantSpecialCapacity) {
                        const stats = getDateStats(db, booking.visitDate);
                        const needed = getBookingPeopleCount(booking);
                        const extra = Math.max(0, needed - stats.remainingPhysical);
                        if (extra > Number(db.settings.schoolGroupExtraCapacityLimit)) {
                            return send(res, 400, { error: "Requested extra spaces exceed configured additional capacity limit." });
                        }
                        booking.specialCapacityApproved = true;
                        booking.extraSpacesApproved = extra;
                    }
                    booking.approvalStatus = "APPROVED";
                    booking.status = "CONFIRMED";
                } else if (act === "REJECT") {
                    booking.approvalStatus = "REJECTED";
                    booking.status = "REJECTED";
                } else {
                    return send(res, 400, { error: "Invalid group action." });
                }
                booking.updatedAt = new Date().toISOString();
                addAuditLog(db, sess.username, `GROUP_${act}`, `${booking.bookingId} (${booking.approvalStatus})`);
                await saveDb(db);
                return send(res, 200, { ok: true, booking: sanitizeBookingForPublic(booking, false) });
            }

            if (pathname === "/api/admin/settings" && method === "GET") {
                const db = await loadDb();
                return send(res, 200, { settings: db.settings || DEFAULT_SETTINGS });
            }

            if (pathname === "/api/admin/settings" && method === "PUT") {
                const db = await loadDb();
                const body = await readJsonBody(req);
                if (!body) return send(res, 400, { error: "Settings payload required." });
                db.settings = Object.assign({}, DEFAULT_SETTINGS, db.settings || {}, body);
                addAuditLog(db, sess.username, "SETTINGS_UPDATED", "Administrator updated campus booking, capacity & pricing rules.");
                await saveDb(db);
                return send(res, 200, { settings: db.settings });
            }

            if (pathname === "/api/admin/credentials" && method === "PUT") {
                const db = await loadDb();
                const body = await readJsonBody(req);
                if (!body || !body.password || String(body.password).length < 6) {
                    return send(res, 400, { error: "Role and new password (min 6 characters) are required." });
                }
                const role = String(body.role || "").toLowerCase();
                if (role !== "admin" && role !== "staff") {
                    return send(res, 400, { error: "Role must be 'admin' or 'staff'." });
                }
                const existing = (db.users || []).find((u) => u.role === role);
                const username = String(body.username || (existing ? existing.username : role)).trim();
                db.users = (db.users || []).filter((u) => u.role !== role);
                db.users.push({
                    role,
                    username,
                    passwordHash: sha256Hex(body.password),
                    name: role === "admin" ? "Campus Administrator" : "Entry Gate Staff"
                });
                addAuditLog(db, sess.username, "CREDENTIALS_UPDATED", `Updated login credentials for role '${role}' (username: ${username}).`);
                await saveDb(db);
                return send(res, 200, { ok: true, message: `Updated ${role} credentials (username: ${username}). Use new credentials on next login.` });
            }

            if (pathname === "/api/admin/privacy/purge" && method === "POST") {
                const db = await loadDb();
                const days = Number((db.settings || DEFAULT_SETTINGS).studentIdRetentionDays) || 30;
                const cutoffDate = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
                let purgedCount = 0;
                for (const b of db.bookings || []) {
                    if (b.visitDate < cutoffDate) {
                        for (const st of b.students || []) {
                            if (!st.idPurged) {
                                st.schoolIdRef = "";
                                st.proofFileName = "";
                                st.proofDataUrl = "";
                                st.idPurged = true;
                                purgedCount++;
                            }
                        }
                    }
                }
                addAuditLog(db, sess.username, "PRIVACY_PURGE", `Purged ${purgedCount} student ID records older than ${days} days.`);
                await saveDb(db);
                return send(res, 200, { purgedCount, cutoffDate });
            }
        }

        return send(res, 404, { error: `API endpoint not found: ${method} ${pathname}` });
    } catch (err) {
        return send(res, 500, { error: err.message || "Internal server error" });
    }
};
