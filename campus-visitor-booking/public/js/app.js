(function () {
    "use strict";

    const state = {
        config: null,
        mode: "INDIVIDUAL", // INDIVIDUAL | SCHOOL_GROUP
        selectedCategory: "General Visitor",
        students: [],
        usedCsvUpload: false,
        lastQuote: null,
        authToken: sessionStorage.getItem("cvb_token") || "",
        authUser: null,
        currentGateScan: null
    };

    const DISALLOWED_GOV_IDS = [
        "aadhaar", "aadhar", "uidai", "pan card", "passport", "driving license",
        "driver license", "voter id", "epic", "ration card", "govt id", "government id", "national id"
    ];

    // --- DOM Helpers ---
    const $ = (sel) => document.querySelector(sel);
    const $$ = (sel) => Array.from(document.querySelectorAll(sel));

    function esc(str) {
        return String(str == null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function todayStr(offsetDays = 0) {
        const d = new Date();
        d.setDate(d.getDate() + offsetDays);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, "0");
        const day = String(d.getDate()).padStart(2, "0");
        return `${y}-${m}-${day}`;
    }

    function badgeClassForStatus(status) {
        const s = String(status || "").toUpperCase();
        if (s.includes("VERIFIED") && !s.includes("PENDING") && !s.includes("ACTION")) return "badge-verified";
        if (s === "APPROVED" || s.includes("CHECKED IN")) return "badge-approved";
        if (s.includes("REJECTED") || s.includes("EXPIRED") || s.includes("ACTION")) return "badge-rejected";
        if (s.includes("PENDING")) return "badge-pending";
        return "badge-neutral";
    }

    async function api(url, opts = {}) {
        const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
        if (state.authToken) {
            headers["X-Auth-Token"] = state.authToken;
        }
        const res = await fetch(url, Object.assign({}, opts, { headers }));
        const contentType = res.headers.get("content-type") || "";
        const data = contentType.includes("application/json") ? await res.json() : await res.text();
        if (!res.ok) {
            const err = new Error((data && data.error) || `Request failed (${res.status})`);
            err.status = res.status;
            err.data = data;
            throw err;
        }
        return data;
    }

    function isDisallowedGovtId(val) {
        const lower = String(val || "").toLowerCase();
        return DISALLOWED_GOV_IDS.some((k) => lower.includes(k));
    }

    // --- Initialization & Config ---
    async function loadConfig() {
        const cfg = await api("/api/config");
        state.config = cfg;
        const s = cfg.settings;
        const cName = s.campusName || "HAL IISc Challakere Campus";
        $("#campus-title").textContent = cName;
        if ($("#footer-campus-name")) $("#footer-campus-name").textContent = cName;
        document.title = `${cName} — Visitor Booking & School Free-Entry System`;
        if ($("#hero-stat-school")) {
            $("#hero-stat-school").textContent = `${s.currencySymbol}${s.schoolStudentPrice} FREE`;
        }
        if ($("#hero-stat-quota-sub")) {
            $("#hero-stat-quota-sub").textContent = `First ${s.generalFreeQuotaPerDay} general visitors FREE, then ${s.currencySymbol}${s.generalPriceAfterQuota}`;
        }
        $("#tag-cat-general").textContent = `1–${s.generalFreeQuotaPerDay} FREE, then ${s.currencySymbol}${s.generalPriceAfterQuota}/person`;
        $("#tag-cat-school").textContent = `${s.currencySymbol}${s.schoolStudentPrice} FREE with valid School ID`;
        $("#privacy-retention-days").textContent = s.studentIdRetentionDays;

        const badgePolicy = $("#badge-id-policy");
        badgePolicy.textContent = s.schoolIdRequired ? "Valid School ID Required" : "School ID Optional";
        badgePolicy.className = "badge " + (s.schoolIdRequired ? "badge-pending" : "badge-neutral");

        const slotSel = $("#time-slot");
        const prevSlot = slotSel.value;
        slotSel.innerHTML = cfg.timeSlots.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
        if (prevSlot) slotSel.value = prevSlot;

        const csvToolbar = $("#csv-upload-toolbar");
        if (state.mode === "SCHOOL_GROUP") {
            csvToolbar.classList.remove("hidden");
            const uploadLabel = csvToolbar.querySelector("label");
            const dlBtn = $("#btn-download-csv-template");
            if (s.allowGroupCsvUpload) {
                uploadLabel.classList.remove("hidden");
                dlBtn.classList.remove("hidden");
                $("#csv-status-note").textContent = "Add students individually or upload a structured CSV/Excel list.";
            } else {
                uploadLabel.classList.add("hidden");
                dlBtn.classList.add("hidden");
                $("#csv-status-note").textContent = "CSV/Excel upload disabled by administrator — add students individually.";
            }
        }
    }

    async function restoreAuth() {
        if (!state.authToken) {
            updateAuthUI();
            return;
        }
        try {
            const me = await api("/api/auth/me");
            state.authUser = me;
        } catch {
            state.authToken = "";
            state.authUser = null;
            sessionStorage.removeItem("cvb_token");
        }
        updateAuthUI();
    }

    function updateAuthUI() {
        const txt = $("#auth-status-text");
        const btnLogout = $("#btn-logout");
        if (state.authUser) {
            txt.textContent = `${state.authUser.name} (${state.authUser.role.toUpperCase()})`;
            btnLogout.classList.remove("hidden");
        } else {
            txt.textContent = "Guest Visitor";
            btnLogout.classList.add("hidden");
        }

        // Gate UI
        if (state.authUser && (state.authUser.role === "staff" || state.authUser.role === "admin")) {
            $("#gate-login-card").classList.add("hidden");
            $("#gate-scanner-card").classList.remove("hidden");
        } else {
            $("#gate-login-card").classList.remove("hidden");
            $("#gate-scanner-card").classList.add("hidden");
        }

        // Admin UI
        if (state.authUser && state.authUser.role === "admin") {
            $("#admin-login-card").classList.add("hidden");
            $("#admin-dashboard").classList.remove("hidden");
            refreshAdminView();
        } else {
            $("#admin-login-card").classList.remove("hidden");
            $("#admin-dashboard").classList.add("hidden");
        }
    }

    // --- Navigation ---
    function switchView(viewName) {
        $$(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === viewName));
        $$(".view-section").forEach((sec) => sec.classList.toggle("active", sec.id === `view-${viewName}`));
        if (viewName === "admin" && state.authUser && state.authUser.role === "admin") {
            refreshAdminView();
        }
    }

    // --- Booking Mode & Student Roster Management ---
    function setBookingMode(mode) {
        state.mode = mode;
        $("#mode-individual").classList.toggle("active", mode === "INDIVIDUAL");
        $("#mode-school-group").classList.toggle("active", mode === "SCHOOL_GROUP");
        $("#card-individual-visitors").classList.toggle("hidden", mode !== "INDIVIDUAL");
        $("#card-school-group").classList.toggle("hidden", mode !== "SCHOOL_GROUP");

        const csvToolbar = $("#csv-upload-toolbar");
        if (mode === "SCHOOL_GROUP") {
            csvToolbar.classList.remove("hidden");
            const allowCsv = state.config && state.config.settings.allowGroupCsvUpload;
            csvToolbar.querySelector("label").classList.toggle("hidden", !allowCsv);
            $("#btn-download-csv-template").classList.toggle("hidden", !allowCsv);
            const targetStu = Math.max(1, parseInt($("#sg-num-students").value || "1", 10));
            if (state.students.length > targetStu && state.students.every((s) => !s.fullName && !s.schoolIdRef)) {
                state.students.length = targetStu;
            }
            syncGroupStudentRows();
        } else {
            csvToolbar.classList.add("hidden");
            syncIndividualStudentRows();
        }
        refreshQuote();
    }

    function makeBlankStudent(index) {
        return {
            fullName: "",
            dobOrAge: "",
            schoolName: state.mode === "SCHOOL_GROUP" ? ($("#sg-school-name").value || "") : "",
            schoolLocation: state.mode === "SCHOOL_GROUP" ? ($("#sg-school-address").value || "") : "",
            classGrade: "",
            schoolIdType: "Current School Identity Card",
            schoolIdRef: "",
            accompanyingAdultName: state.mode === "SCHOOL_GROUP" ? ($("#sg-teacher-name").value || "") : "",
            accompanyingAdultMobile: state.mode === "SCHOOL_GROUP" ? ($("#sg-teacher-mobile").value || "") : "",
            proofFileName: "",
            proofFileData: ""
        };
    }

    function syncIndividualStudentRows() {
        const count = Math.max(0, parseInt($("#count-school").value || "0", 10));
        while (state.students.length < count) state.students.push(makeBlankStudent(state.students.length));
        if (state.students.length > count) state.students.length = count;
        renderStudentRows();
    }

    function syncGroupStudentRows() {
        const count = Math.max(0, parseInt($("#sg-num-students").value || "0", 10));
        if (state.students.length === 0 && count > 0) {
            state.students.push(makeBlankStudent(0));
        }
        renderStudentRows();
    }

    function renderStudentRows() {
        const card = $("#card-student-verification");
        const container = $("#student-rows-container");
        const schoolCount = state.mode === "SCHOOL_GROUP"
            ? Math.max(0, parseInt($("#sg-num-students").value || "0", 10))
            : Math.max(0, parseInt($("#count-school").value || "0", 10));

        if (schoolCount === 0 && state.students.length === 0) {
            card.classList.add("hidden");
            container.innerHTML = "";
            return;
        }
        card.classList.remove("hidden");

        const idTypes = (state.config && state.config.allowedSchoolIdTypes) || [
            "Current School Identity Card",
            "School-Issued Student ID",
            "School Enrollment / Identity Document"
        ];

        if (state.mode === "SCHOOL_GROUP") {
            const rowsHtml = state.students.map((st, idx) => `
                <tr>
                    <td>${idx + 1}</td>
                    <td><input type="text" class="sg-st-field" data-idx="${idx}" data-field="fullName" value="${esc(st.fullName)}" placeholder="Student Name"></td>
                    <td><input type="text" class="sg-st-field" data-idx="${idx}" data-field="classGrade" value="${esc(st.classGrade)}" placeholder="e.g. Grade 8"></td>
                    <td>
                        <select class="sg-st-field" data-idx="${idx}" data-field="schoolIdType">
                            ${idTypes.map((t) => `<option value="${esc(t)}" ${st.schoolIdType === t ? "selected" : ""}>${esc(t)}</option>`).join("")}
                        </select>
                    </td>
                    <td><input type="text" class="sg-st-field" data-idx="${idx}" data-field="schoolIdRef" value="${esc(st.schoolIdRef)}" placeholder="School ID / Ref No."></td>
                    <td>
                        <input type="file" class="sg-st-file" data-idx="${idx}" accept=".png,.jpg,.jpeg,.pdf" style="font-size: 0.75rem;">
                        ${st.proofFileName ? `<div class="helper-text">${esc(st.proofFileName)}</div>` : ""}
                    </td>
                    <td><span class="badge badge-pending">PENDING VERIFICATION</span></td>
                    <td><button type="button" class="btn btn-secondary btn-sm btn-remove-student" data-idx="${idx}">Remove</button></td>
                </tr>
            `).join("");

            const mismatchWarn = state.students.length !== schoolCount
                ? `<div class="alert alert-warn">You specified <strong>${schoolCount}</strong> students in School Details and currently have <strong>${state.students.length}</strong> students in the list. Please match the list count (add rows or upload CSV/Excel) before submitting.</div>`
                : "";

            container.innerHTML = `
                ${mismatchWarn}
                <div class="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>#</th>
                                <th>Student Name</th>
                                <th>Class</th>
                                <th>School ID Type</th>
                                <th>School ID / Ref</th>
                                <th>ID Proof (Optional)</th>
                                <th>Verification Status</th>
                                <th></th>
                            </tr>
                        </thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>
            `;
        } else {
            container.innerHTML = state.students.map((st, idx) => `
                <div class="student-card">
                    <div class="student-card-head">
                        <span>School Student #${idx + 1}</span>
                        <span class="badge badge-pending">PENDING VERIFICATION</span>
                    </div>
                    <div class="form-grid-3">
                        <div class="field">
                            <label>Student Full Name *</label>
                            <input type="text" class="sg-st-field" data-idx="${idx}" data-field="fullName" value="${esc(st.fullName)}" placeholder="Full Name">
                        </div>
                        <div class="field">
                            <label>Date of Birth / Age *</label>
                            <input type="text" class="sg-st-field" data-idx="${idx}" data-field="dobOrAge" value="${esc(st.dobOrAge)}" placeholder="YYYY-MM-DD or Age">
                        </div>
                        <div class="field">
                            <label>Class / Grade *</label>
                            <input type="text" class="sg-st-field" data-idx="${idx}" data-field="classGrade" value="${esc(st.classGrade)}" placeholder="e.g., Grade 7">
                        </div>
                        <div class="field">
                            <label>School Name *</label>
                            <input type="text" class="sg-st-field" data-idx="${idx}" data-field="schoolName" value="${esc(st.schoolName)}" placeholder="School Name">
                        </div>
                        <div class="field">
                            <label>School Location *</label>
                            <input type="text" class="sg-st-field" data-idx="${idx}" data-field="schoolLocation" value="${esc(st.schoolLocation)}" placeholder="City / Area">
                        </div>
                        <div class="field">
                            <label>Valid School ID Type *</label>
                            <select class="sg-st-field" data-idx="${idx}" data-field="schoolIdType">
                                ${idTypes.map((t) => `<option value="${esc(t)}" ${st.schoolIdType === t ? "selected" : ""}>${esc(t)}</option>`).join("")}
                            </select>
                        </div>
                        <div class="field">
                            <label>School ID / Reference No. *</label>
                            <input type="text" class="sg-st-field" data-idx="${idx}" data-field="schoolIdRef" value="${esc(st.schoolIdRef)}" placeholder="School-issued ID number">
                        </div>
                        <div class="field">
                            <label>Accompanying Teacher / Adult Name *</label>
                            <input type="text" class="sg-st-field" data-idx="${idx}" data-field="accompanyingAdultName" value="${esc(st.accompanyingAdultName)}" placeholder="Adult Name">
                        </div>
                        <div class="field">
                            <label>Accompanying Adult Mobile *</label>
                            <input type="tel" class="sg-st-field" data-idx="${idx}" data-field="accompanyingAdultMobile" value="${esc(st.accompanyingAdultMobile)}" placeholder="10-digit mobile">
                        </div>
                        <div class="field full">
                            <label>Upload Valid School ID Proof (Image/PDF — Private &amp; Admin-Only)</label>
                            <input type="file" class="sg-st-file" data-idx="${idx}" accept=".png,.jpg,.jpeg,.pdf">
                            ${st.proofFileName ? `<span class="helper-text">Attached: ${esc(st.proofFileName)}</span>` : ""}
                        </div>
                    </div>
                </div>
            `).join("");
        }

        // Bind input listeners
        $$(".sg-st-field").forEach((el) => {
            el.addEventListener("input", (e) => {
                const i = parseInt(e.target.dataset.idx, 10);
                const f = e.target.dataset.field;
                state.students[i][f] = e.target.value;
                if (f === "schoolIdRef" && isDisallowedGovtId(e.target.value)) {
                    alert("Do NOT treat Aadhaar or another government ID as proof that someone is currently a school student. Use school-issued identification.");
                    e.target.value = "";
                    state.students[i][f] = "";
                }
            });
        });

        $$(".sg-st-file").forEach((el) => {
            el.addEventListener("change", (e) => {
                const i = parseInt(e.target.dataset.idx, 10);
                const file = e.target.files[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                    state.students[i].proofFileName = file.name;
                    state.students[i].proofFileData = reader.result;
                };
                reader.readAsDataURL(file);
            });
        });

        $$(".btn-remove-student").forEach((btn) => {
            btn.addEventListener("click", (e) => {
                const i = parseInt(e.target.dataset.idx, 10);
                state.students.splice(i, 1);
                renderStudentRows();
                refreshQuote();
            });
        });
    }

    // --- CSV & Zero-Dep XLSX Parser ---
    function parseCsvText(text) {
        const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((l) => l.trim().length > 0);
        const rows = [];
        for (const line of lines) {
            const cols = [];
            let cur = "";
            let inQuotes = false;
            const sep = line.includes("\t") && !line.includes(",") ? "\t" : ",";
            for (let i = 0; i < line.length; i++) {
                const ch = line[i];
                if (ch === '"') {
                    if (inQuotes && line[i + 1] === '"') {
                        cur += '"';
                        i++;
                    } else {
                        inQuotes = !inQuotes;
                    }
                } else if (ch === sep && !inQuotes) {
                    cols.push(cur.trim());
                    cur = "";
                } else {
                    cur += ch;
                }
            }
            cols.push(cur.trim());
            rows.push(cols);
        }
        return rows;
    }

    async function parseXlsxFile(arrayBuffer) {
        // Minimal ZIP central directory reader using browser native DecompressionStream('deflate-raw')
        const bytes = new Uint8Array(arrayBuffer);
        const view = new DataView(arrayBuffer);
        const entries = {};
        let offset = 0;
        while (offset + 30 < bytes.length) {
            const sig = view.getUint32(offset, true);
            if (sig !== 0x04034b50) break;
            const method = view.getUint16(offset + 8, true);
            let compSize = view.getUint32(offset + 18, true);
            const nameLen = view.getUint16(offset + 26, true);
            const extraLen = view.getUint16(offset + 28, true);
            const name = new TextDecoder().decode(bytes.slice(offset + 30, offset + 30 + nameLen));
            const dataStart = offset + 30 + nameLen + extraLen;
            // Note: if bit 3 of flag is set (data descriptor), fallback scan for next PK header
            if (compSize === 0 && (view.getUint16(offset + 6, true) & 8)) {
                let p = dataStart;
                while (p + 4 < bytes.length && view.getUint32(p, true) !== 0x08074b50 && view.getUint32(p, true) !== 0x04034b50 && view.getUint32(p, true) !== 0x02014b50) {
                    p++;
                }
                compSize = p - dataStart;
                const rawSlice = bytes.slice(dataStart, dataStart + compSize);
                entries[name] = { method, rawSlice };
                offset = p + (view.getUint32(p, true) === 0x08074b50 ? 16 : 0);
            } else {
                const rawSlice = bytes.slice(dataStart, dataStart + compSize);
                entries[name] = { method, rawSlice };
                offset = dataStart + compSize;
            }
        }

        async function readZipText(entry) {
            if (!entry) return "";
            if (entry.method === 0) return new TextDecoder().decode(entry.rawSlice);
            if (entry.method === 8 && typeof DecompressionStream !== "undefined") {
                const ds = new DecompressionStream("deflate-raw");
                const stream = new Blob([entry.rawSlice]).stream().pipeThrough(ds);
                return await new Response(stream).text();
            }
            throw new Error("Unsupported XLSX compression in this browser; please save as CSV.");
        }

        const sharedXml = await readZipText(entries["xl/sharedStrings.xml"]);
        const sheetXml = await readZipText(entries["xl/worksheets/sheet1.xml"]);
        if (!sheetXml) throw new Error("Could not find worksheet in Excel file.");

        const parser = new DOMParser();
        const sharedStrings = [];
        if (sharedXml) {
            const sDoc = parser.parseFromString(sharedXml, "application/xml");
            sDoc.querySelectorAll("si").forEach((si) => {
                sharedStrings.push(Array.from(si.querySelectorAll("t")).map((t) => t.textContent).join(""));
            });
        }

        const wDoc = parser.parseFromString(sheetXml, "application/xml");
        const rows = [];
        wDoc.querySelectorAll("sheetData > row").forEach((rEl) => {
            const rCols = [];
            rEl.querySelectorAll("c").forEach((cEl) => {
                const type = cEl.getAttribute("t");
                const vEl = cEl.querySelector("v");
                let val = vEl ? vEl.textContent : "";
                if (type === "s") val = sharedStrings[parseInt(val, 10)] || "";
                else if (type === "inlineStr") val = cEl.textContent || "";
                rCols.push(val.trim());
            });
            if (rCols.some((c) => c !== "")) rows.push(rCols);
        });
        return rows;
    }

    async function handleStudentListFile(file) {
        if (!file) return;
        let rows = [];
        if (file.name.toLowerCase().endsWith(".xlsx")) {
            const buf = await file.arrayBuffer();
            rows = await parseXlsxFile(buf);
        } else {
            const txt = await file.text();
            rows = parseCsvText(txt);
        }
        if (rows.length === 0) throw new Error("Uploaded file is empty.");

        // Skip header row if first cell looks like "name" or "student"
        let start = 0;
        if (/name|student/i.test(rows[0][0] || "")) start = 1;

        const allowed = (state.config && state.config.allowedSchoolIdTypes) || [];
        const imported = [];
        for (let i = start; i < rows.length; i++) {
            const r = rows[i];
            if (!r[0]) continue;
            const idTypeRaw = r[2] || "Current School Identity Card";
            const idRefRaw = r[3] || "";
            if (isDisallowedGovtId(idTypeRaw) || isDisallowedGovtId(idRefRaw)) {
                throw new Error(`Row ${i + 1}: Government IDs (Aadhaar/PAN/Passport) cannot be used as school student proof.`);
            }
            const idType = allowed.find((a) => a.toLowerCase() === idTypeRaw.toLowerCase()) || "Current School Identity Card";
            imported.push({
                fullName: r[0],
                classGrade: r[1] || "Grade 8",
                schoolIdType: idType,
                schoolIdRef: idRefRaw,
                schoolName: $("#sg-school-name").value || "",
                schoolLocation: $("#sg-school-address").value || "",
                accompanyingAdultName: $("#sg-teacher-name").value || "",
                accompanyingAdultMobile: $("#sg-teacher-mobile").value || "",
                proofFileName: "",
                proofFileData: ""
            });
        }
        if (imported.length === 0) throw new Error("No valid student rows found in file.");
        state.students = imported;
        state.usedCsvUpload = true;
        $("#sg-num-students").value = imported.length;
        renderStudentRows();
        refreshQuote();
    }

    // --- Live Quote & Capacity ---
    function gatherQuotePayload() {
        const visitDate = $("#visit-date").value || todayStr();
        if (state.mode === "SCHOOL_GROUP") {
            const numStu = Math.max(0, parseInt($("#sg-num-students").value || "0", 10));
            const numTch = Math.max(0, parseInt($("#sg-num-teachers").value || "0", 10));
            return {
                visitDate,
                bookingType: "SCHOOL_GROUP",
                generalCount: 0,
                collegeCount: 0,
                otherCount: 0,
                schoolStudentCount: numStu,
                teacherAdultCount: numTch,
                students: state.students
            };
        }
        return {
            visitDate,
            bookingType: "INDIVIDUAL",
            generalCount: Math.max(0, parseInt($("#count-general").value || "0", 10)),
            collegeCount: Math.max(0, parseInt($("#count-college").value || "0", 10)),
            otherCount: Math.max(0, parseInt($("#count-other").value || "0", 10)),
            schoolStudentCount: Math.max(0, parseInt($("#count-school").value || "0", 10)),
            teacherAdultCount: 0,
            students: state.students
        };
    }

    async function refreshQuote() {
        const payload = gatherQuotePayload();
        $("#summary-date-label").textContent = payload.visitDate;
        try {
            const q = await api("/api/quote", { method: "POST", body: JSON.stringify(payload) });
            state.lastQuote = q;
            renderQuoteSummary(q);
        } catch (err) {
            console.error(err);
        }
    }

    function renderQuoteSummary(q) {
        const st = q.dateStats;
        const cur = q.currencySymbol || "₹";

        // Physical Capacity meter
        const capPct = Math.min(100, Math.round((st.occupiedPhysical / Math.max(1, st.effectivePhysicalCapacity)) * 100));
        $("#meter-physical-text").textContent = `${st.occupiedPhysical} / ${st.effectivePhysicalCapacity}`;
        const capFill = $("#meter-physical-fill");
        capFill.style.width = `${capPct}%`;
        capFill.className = "meter-fill" + (capPct >= 95 ? " danger" : capPct >= 75 ? " warn" : "");
        $("#meter-physical-sub").textContent = `${st.remainingPhysical} visitor spaces remaining on ${q.visitDate}`;

        // General Free Quota meter
        const qPct = Math.min(100, Math.round((st.usedGeneralQuota / Math.max(1, st.generalFreeQuotaPerDay)) * 100));
        $("#meter-quota-text").textContent = `${st.usedGeneralQuota} / ${st.generalFreeQuotaPerDay}`;
        const qFill = $("#meter-quota-fill");
        qFill.style.width = `${qPct}%`;
        qFill.className = "meter-fill" + (qPct >= 100 ? " warn" : "");
        $("#meter-quota-sub").textContent = `${st.remainingGeneralFreeQuota} free general slots remaining (General 101+ = ${cur}${q.generalUnitPrice}/person)`;

        // Capacity Exceeded Alert
        const capAlert = $("#summary-capacity-alert");
        const specialBox = $("#summary-special-cap-box");
        const submitBtn = $("#btn-submit-booking");
        if (q.capacityExceeded) {
            capAlert.textContent = q.capacityMessage;
            capAlert.classList.remove("hidden");
            if (q.canRequestSpecialCapacity) {
                specialBox.classList.remove("hidden");
                submitBtn.disabled = !$("#chk-request-special-capacity").checked;
            } else {
                specialBox.classList.add("hidden");
                submitBtn.disabled = true;
            }
        } else if (q.groupSizeExceeded && state.config && state.config.settings.schoolGroupApprovalMode !== "admin_approval_required") {
            capAlert.textContent = q.groupSizeMessage;
            capAlert.classList.remove("hidden");
            specialBox.classList.add("hidden");
            submitBtn.disabled = true;
        } else {
            capAlert.classList.add("hidden");
            specialBox.classList.add("hidden");
            submitBtn.disabled = false;
        }

        // Itemized Price Summary
        const lines = [];
        const nonSchool = q.nonSchoolVisitors;
        if (nonSchool > 0 || (q.teacherAdultCount > 0 && q.teacherPricingMode === "normal")) {
            if (q.generalFreeCount > 0) {
                lines.push(`<div class="summary-row"><span>General Free</span><strong>${q.generalFreeCount}</strong></div>`);
            }
            if (q.generalPaidCount > 0) {
                lines.push(`<div class="summary-row"><span>General Paid (${q.generalPaidCount} × ${cur}${q.generalUnitPrice})</span><strong>${cur}${q.generalAmount}</strong></div>`);
            }
        }
        if (q.teacherAdultCount > 0) {
            if (q.teacherPricingMode === "exempt_free") {
                lines.push(`<div class="summary-row"><span>Teachers / Adults (${q.teacherAdultCount} — Exempt)</span><strong>FREE (${cur}0)</strong></div>`);
            } else if (q.teacherPricingMode === "custom_rate") {
                lines.push(`<div class="summary-row"><span>Teachers / Adults (${q.teacherAdultCount})</span><strong>${cur}${q.teacherAmount}</strong></div>`);
            } else {
                lines.push(`<div class="summary-row"><span>Teachers / Adults (${q.teacherAdultCount})</span><span>Included in general rule</span></div>`);
            }
        }
        if (q.schoolStudentCount > 0) {
            lines.push(`<div class="summary-row"><span>School Students (${q.schoolStudentCount})</span><strong>FREE (${cur}${q.schoolStudentAmount})</strong></div>`);
        }
        if (lines.length === 0) {
            lines.push(`<div class="summary-row"><span>Select visitors to calculate pricing</span><strong>${cur}0</strong></div>`);
        }
        $("#price-summary-lines").innerHTML = lines.join("");
        $("#price-summary-total").textContent = `${cur}${q.totalAmount}`;

        const verNote = $("#summary-verification-note");
        if (q.schoolStudentCount > 0 && state.config && state.config.settings.schoolStudentVerificationRequired) {
            verNote.textContent = "Note: Only VERIFIED school students receive the ₹0 school-student exemption. Students start as PENDING VERIFICATION and are never auto-charged without coordinator correction opportunity.";
        } else {
            verNote.textContent = "";
        }
    }

    // --- Submit Booking ---
    async function submitBooking() {
        const errBox = $("#submit-error-box");
        errBox.classList.add("hidden");

        if (!$("#privacy-consent").checked) {
            errBox.textContent = "Please accept the School ID & Minor Data Privacy Notice before submitting.";
            errBox.classList.remove("hidden");
            return;
        }

        const visitDate = $("#visit-date").value;
        const timeSlot = $("#time-slot").value;
        let payload;

        if (state.mode === "SCHOOL_GROUP") {
            const schoolDetails = {
                schoolName: $("#sg-school-name").value.trim(),
                schoolAddress: $("#sg-school-address").value.trim(),
                schoolContact: $("#sg-school-contact").value.trim(),
                schoolEmail: $("#sg-school-email").value.trim(),
                teacherName: $("#sg-teacher-name").value.trim(),
                teacherMobile: $("#sg-teacher-mobile").value.trim(),
                purposeOfVisit: $("#sg-purpose").value.trim()
            };
            payload = {
                bookingType: "SCHOOL_GROUP",
                visitorCategory: "School Student",
                visitDate,
                timeSlot,
                contactName: schoolDetails.teacherName,
                contactMobile: schoolDetails.teacherMobile,
                contactEmail: schoolDetails.schoolEmail,
                generalCount: 0,
                collegeCount: 0,
                otherCount: 0,
                schoolStudentCount: Math.max(0, parseInt($("#sg-num-students").value || "0", 10)),
                teacherAdultCount: Math.max(0, parseInt($("#sg-num-teachers").value || "0", 10)),
                schoolDetails,
                students: state.students,
                usedCsvUpload: state.usedCsvUpload,
                requestSpecialCapacity: $("#chk-request-special-capacity").checked
            };
        } else {
            payload = {
                bookingType: "INDIVIDUAL",
                visitorCategory: state.selectedCategory,
                visitDate,
                timeSlot,
                contactName: $("#contact-name").value.trim(),
                contactMobile: $("#contact-mobile").value.trim(),
                contactEmail: $("#contact-email").value.trim(),
                generalCount: Math.max(0, parseInt($("#count-general").value || "0", 10)),
                collegeCount: Math.max(0, parseInt($("#count-college").value || "0", 10)),
                otherCount: Math.max(0, parseInt($("#count-other").value || "0", 10)),
                schoolStudentCount: Math.max(0, parseInt($("#count-school").value || "0", 10)),
                teacherAdultCount: 0,
                schoolDetails: null,
                students: state.students
            };
        }

        try {
            const res = await api("/api/bookings", { method: "POST", body: JSON.stringify(payload) });
            showBookingConfirmation(res.booking, res.quote);
            refreshQuote();
        } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove("hidden");
        }
    }

    function showBookingConfirmation(booking, quote) {
        const panel = $("#booking-confirmation-panel");
        panel.classList.remove("hidden");
        const qrSvg = window.CampusQR.renderSvg(booking.qrToken, 175);
        const cur = (state.config && state.config.settings.currencySymbol) || "₹";
        const schoolLabel = booking.schoolDetails ? booking.schoolDetails.schoolName : booking.visitorCategory;

        const indivQrHtml = (booking.students || []).map((st) => `
            <div style="border: 1px solid var(--border); padding: 0.75rem; border-radius: 8px; display: flex; gap: 0.9rem; align-items: center; background: var(--surface-muted);">
                <div class="qr-box">${window.CampusQR.renderSvg(st.qrToken, 96)}</div>
                <div>
                    <strong>${esc(st.fullName)}</strong> (${esc(st.classGrade)})<br>
                    <span class="mono">${esc(st.qrToken)}</span><br>
                    <span class="badge ${badgeClassForStatus(st.verificationStatus)}">${esc(st.verificationStatus)}</span>
                    <div class="helper-text">Student ID masked: ${esc(st.schoolIdMasked)} (not embedded in QR)</div>
                </div>
            </div>
        `).join("");

        panel.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 0.75rem;">
                <div>
                    <span class="badge ${badgeClassForStatus(booking.approvalStatus)}">${esc(booking.status)} — ${esc(booking.approvalStatus)}</span>
                    <h2 style="margin: 0.4rem 0 0.2rem;">Booking Confirmed: <span class="mono">${esc(booking.bookingId)}</span></h2>
                    <p class="card-desc" style="margin: 0;">Present this QR pass at Campus Entry. Student ID numbers are strictly omitted from QR codes for privacy.</p>
                </div>
                <div style="display: flex; gap: 0.5rem;" class="no-print">
                    <button type="button" class="btn btn-secondary btn-sm" onclick="window.print()">Print Pass</button>
                    <button type="button" class="btn btn-primary btn-sm" id="btn-new-booking-reset">+ New Booking</button>
                </div>
            </div>
            <div class="divider"></div>
            <div class="qr-pass">
                <div class="qr-box">${qrSvg}</div>
                <div>
                    <div class="mono" style="font-weight: 700; color: var(--primary);">${esc(booking.qrToken)}</div>
                    <p style="margin: 0.35rem 0;"><strong>${esc(schoolLabel)}</strong> • Coordinator/Contact: ${esc(booking.contactName)}</p>
                    <p style="margin: 0.2rem 0;">Visit Date: <strong>${esc(booking.visitDate)}</strong> | Time Slot: <strong>${esc(booking.timeSlot)}</strong></p>
                    <p style="margin: 0.2rem 0;">
                        General Free: <strong>${booking.pricing.generalFreeCount}</strong> |
                        General Paid: <strong>${booking.pricing.generalPaidCount}</strong> |
                        School Students: <strong>${booking.schoolStudentCount} (FREE)</strong> |
                        Total Payable: <strong>${cur}${booking.pricing.totalAmount}</strong>
                    </p>
                </div>
            </div>
            ${booking.students && booking.students.length > 0 ? `
                <div style="margin-top: 1rem;">
                    <button type="button" class="btn btn-secondary btn-sm no-print" id="btn-toggle-indiv-qr">Show / Hide Individual Student QR Passes (${booking.students.length})</button>
                    <div id="indiv-qr-grid" class="hidden" style="margin-top: 0.85rem; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: 0.75rem;">
                        ${indivQrHtml}
                    </div>
                </div>
            ` : ""}
        `;

        $("#btn-new-booking-reset").addEventListener("click", () => {
            panel.classList.add("hidden");
            state.students = [];
            state.usedCsvUpload = false;
            renderStudentRows();
            refreshQuote();
        });
        const tgl = $("#btn-toggle-indiv-qr");
        if (tgl) {
            tgl.addEventListener("click", () => $("#indiv-qr-grid").classList.toggle("hidden"));
        }
        panel.scrollIntoView({ behavior: "smooth" });
    }

    // --- My Booking Lookup & Coordinator Correction Flow ---
    async function lookupBooking(bookingId, contact) {
        const area = $("#lookup-result-area");
        area.innerHTML = `<div class="card">Searching...</div>`;
        try {
            const q = new URLSearchParams({ bookingId: bookingId.trim() });
            if (contact && contact.trim()) q.set("contact", contact.trim());
            const res = await api(`/api/bookings/lookup?${q.toString()}`);
            renderLookupResult(res.booking, res.quote);
        } catch (err) {
            area.innerHTML = `<div class="card"><div class="alert alert-danger">${esc(err.message)}</div></div>`;
        }
    }

    function renderLookupResult(b, quote) {
        const area = $("#lookup-result-area");
        const cur = (state.config && state.config.settings.currencySymbol) || "₹";
        const qrSvg = window.CampusQR.renderSvg(b.qrToken, 150);
        const idTypes = (state.config && state.config.allowedSchoolIdTypes) || [
            "Current School Identity Card",
            "School-Issued Student ID",
            "School Enrollment / Identity Document"
        ];

        const hasFailed = (b.students || []).some((s) => s.verificationStatus === "REJECTED" || s.verificationStatus === "EXPIRED");
        const failBanner = hasFailed
            ? `<div class="alert alert-danger"><strong>Verification Notice:</strong> School student eligibility could not be verified. Please contact the administrator.<br><span class="helper-text" style="color: inherit;">You are not automatically charged for unverified students. Use the correction option below to update student details or upload a valid school-issued ID.</span></div>`
            : "";

        const studentsRows = (b.students || []).map((st) => `
            <tr>
                <td>${esc(st.fullName)}</td>
                <td>${esc(st.classGrade)}</td>
                <td class="mono">${esc(st.schoolIdMasked || "—")}</td>
                <td>${esc(st.schoolIdType)}</td>
                <td><span class="badge ${badgeClassForStatus(st.verificationStatus)}">${esc(st.verificationStatus)}</span></td>
                <td>${esc(st.correctionNote || "—")}</td>
                <td>
                    ${(st.verificationStatus === "REJECTED" || st.verificationStatus === "EXPIRED")
                        ? `<button type="button" class="btn btn-warn btn-sm btn-open-correct" data-bid="${esc(b.bookingId)}" data-sid="${esc(st.studentId)}" data-name="${esc(st.fullName)}" data-cls="${esc(st.classGrade)}" data-type="${esc(st.schoolIdType)}">Correct &amp; Resubmit</button>`
                        : `<span class="helper-text">No action needed</span>`
                    }
                </td>
            </tr>
        `).join("");

        area.innerHTML = `
            <div class="card">
                ${failBanner}
                <div class="qr-pass" style="margin-bottom: 1rem;">
                    <div class="qr-box">${qrSvg}</div>
                    <div>
                        <span class="badge ${badgeClassForStatus(b.approvalStatus)}">${esc(b.status)} • ${esc(b.approvalStatus)}</span>
                        <span class="badge ${badgeClassForStatus(b.checkInStatus)}">${esc(b.checkInStatus)}</span>
                        <h3 style="margin: 0.4rem 0 0.2rem;"><span class="mono">${esc(b.bookingId)}</span> — ${esc(b.schoolDetails ? b.schoolDetails.schoolName : b.visitorCategory)}</h3>
                        <p style="margin: 0.2rem 0;">Coordinator/Contact: <strong>${esc(b.contactName)}</strong> | Date: <strong>${esc(b.visitDate)}</strong> | Slot: <strong>${esc(b.timeSlot)}</strong></p>
                        <p style="margin: 0.2rem 0;">QR Token: <span class="mono">${esc(b.qrToken)}</span></p>
                        <p style="margin: 0.2rem 0;">
                            General Free: <strong>${b.pricing.generalFreeCount}</strong> |
                            General Paid: <strong>${b.pricing.generalPaidCount}</strong> |
                            Verified School Students (FREE): <strong>${b.pricing.schoolStudentFreeCount}</strong> |
                            Total: <strong>${cur}${b.pricing.totalAmount}</strong>
                        </p>
                    </div>
                </div>
                ${b.students && b.students.length > 0 ? `
                    <h3 style="font-size: 0.98rem; margin-bottom: 0.5rem;">Student Verification Roster (ID numbers masked for privacy)</h3>
                    <div class="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>Name</th>
                                    <th>Class</th>
                                    <th>School ID (Masked)</th>
                                    <th>ID Type</th>
                                    <th>Verification Status</th>
                                    <th>Admin Note</th>
                                    <th>Action</th>
                                </tr>
                            </thead>
                            <tbody>${studentsRows}</tbody>
                        </table>
                    </div>
                    <div id="correction-editor-box" class="card hidden" style="margin-top: 1rem; background: var(--surface-muted);"></div>
                ` : ""}
            </div>
        `;

        $$(".btn-open-correct").forEach((btn) => {
            btn.addEventListener("click", () => {
                const ed = $("#correction-editor-box");
                ed.classList.remove("hidden");
                ed.innerHTML = `
                    <h4 style="margin: 0 0 0.6rem;">Correct Student Details — ${esc(btn.dataset.name)}</h4>
                    <div class="form-grid">
                        <div class="field">
                            <label>Student Name</label>
                            <input type="text" id="corr-name" value="${esc(btn.dataset.name)}">
                        </div>
                        <div class="field">
                            <label>Class / Grade</label>
                            <input type="text" id="corr-class" value="${esc(btn.dataset.cls)}">
                        </div>
                        <div class="field">
                            <label>Valid School ID Type (No Aadhaar/Govt ID)</label>
                            <select id="corr-id-type">
                                ${idTypes.map((t) => `<option value="${esc(t)}" ${btn.dataset.type === t ? "selected" : ""}>${esc(t)}</option>`).join("")}
                            </select>
                        </div>
                        <div class="field">
                            <label>Updated School ID / Reference Number</label>
                            <input type="text" id="corr-id-ref" placeholder="Enter valid school-issued ID number">
                        </div>
                        <div class="field full">
                            <label>Upload Updated School ID Proof (Image/PDF)</label>
                            <input type="file" id="corr-file" accept=".png,.jpg,.jpeg,.pdf">
                        </div>
                        <div class="field full" style="flex-direction: row; gap: 0.6rem;">
                            <button type="button" class="btn btn-primary" id="btn-submit-correction">Resubmit for Verification</button>
                            <button type="button" class="btn btn-secondary" id="btn-cancel-correction">Cancel</button>
                        </div>
                    </div>
                    <div id="corr-err" class="alert alert-danger hidden" style="margin-top: 0.6rem;"></div>
                `;
                let proofData = "";
                let proofName = "";
                $("#corr-file").addEventListener("change", (ev) => {
                    const f = ev.target.files[0];
                    if (!f) return;
                    proofName = f.name;
                    const r = new FileReader();
                    r.onload = () => { proofData = r.result; };
                    r.readAsDataURL(f);
                });
                $("#btn-cancel-correction").addEventListener("click", () => ed.classList.add("hidden"));
                $("#btn-submit-correction").addEventListener("click", async () => {
                    const errEl = $("#corr-err");
                    errEl.classList.add("hidden");
                    try {
                        await api(`/api/bookings/${encodeURIComponent(btn.dataset.bid)}/correct`, {
                            method: "PUT",
                            body: JSON.stringify({
                                studentId: btn.dataset.sid,
                                fullName: $("#corr-name").value.trim(),
                                classGrade: $("#corr-class").value.trim(),
                                schoolIdType: $("#corr-id-type").value,
                                schoolIdRef: $("#corr-id-ref").value.trim(),
                                proofFileName: proofName,
                                proofFileData: proofData
                            })
                        });
                        lookupBooking(btn.dataset.bid, $("#lookup-contact").value);
                    } catch (err) {
                        errEl.textContent = err.message;
                        errEl.classList.remove("hidden");
                    }
                });
            });
        });
    }

    // --- Gate Check-In ---
    async function performLogin(username, password, errSelector) {
        const errEl = $(errSelector);
        errEl.classList.add("hidden");
        try {
            const res = await api("/api/auth/login", {
                method: "POST",
                body: JSON.stringify({ username, password })
            });
            state.authToken = res.token;
            state.authUser = { username: res.username, role: res.role, name: res.name };
            sessionStorage.setItem("cvb_token", res.token);
            updateAuthUI();
        } catch (err) {
            errEl.textContent = err.message;
            errEl.classList.remove("hidden");
        }
    }

    async function scanGateToken(token) {
        const resBox = $("#gate-scan-result");
        resBox.innerHTML = `<p class="helper-text">Scanning pass...</p>`;
        try {
            const data = await api(`/api/gate/scan?token=${encodeURIComponent(token.trim())}`);
            state.currentGateScan = data;
            resBox.innerHTML = `
                <div class="card" style="background: var(--surface-muted); margin-bottom: 0;">
                    <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem;">
                        <h3 style="margin: 0;">${esc(data.schoolName)} <span class="mono" style="font-size: 0.85rem;">(${esc(data.bookingId)})</span></h3>
                        <span class="badge ${badgeClassForStatus(data.checkInStatus)}">${esc(data.checkInStatus)}</span>
                    </div>
                    <div class="divider"></div>
                    <div class="form-grid-3">
                        <div><span class="helper-text">School / Group</span><br><strong>${esc(data.schoolName)}</strong></div>
                        <div><span class="helper-text">Teacher / Coordinator</span><br><strong>${esc(data.teacherCoordinator)}</strong></div>
                        <div><span class="helper-text">Number of Students</span><br><strong>${data.numberOfStudents}</strong></div>
                        <div><span class="helper-text">Number of Adults</span><br><strong>${data.numberOfAdults}</strong></div>
                        <div><span class="helper-text">Visit Date</span><br><strong>${esc(data.visitDate)}</strong></div>
                        <div><span class="helper-text">Time Slot</span><br><strong>${esc(data.timeSlot)}</strong></div>
                        <div><span class="helper-text">Verification Status</span><br><span class="badge ${badgeClassForStatus(data.verificationStatus)}">${esc(data.verificationStatus)}</span></div>
                        <div><span class="helper-text">Check-in Status</span><br><strong>${esc(data.checkInStatus)}</strong></div>
                    </div>
                    ${data.studentPass ? `
                        <div class="alert alert-info" style="margin-top: 0.85rem; margin-bottom: 0;">
                            Individual Pass Scanned: <strong>${esc(data.studentPass.fullName)}</strong> (${esc(data.studentPass.classGrade)}) — ${esc(data.studentPass.verificationStatus)}
                        </div>
                    ` : ""}
                    <div style="margin-top: 1rem; display: flex; gap: 0.75rem; flex-wrap: wrap;">
                        <button type="button" class="btn btn-success" id="btn-gate-checkin">GROUP CHECKED IN</button>
                        <button type="button" class="btn btn-secondary" id="btn-gate-checkout">GROUP CHECKED OUT</button>
                    </div>
                    <div id="gate-action-msg" class="helper-text" style="margin-top: 0.5rem;"></div>
                </div>
            `;
            $("#btn-gate-checkin").addEventListener("click", () => markGateStatus(data.bookingId, "GROUP CHECKED IN", token));
            $("#btn-gate-checkout").addEventListener("click", () => markGateStatus(data.bookingId, "GROUP CHECKED OUT", token));
        } catch (err) {
            resBox.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
        }
    }

    async function markGateStatus(bookingId, action, token) {
        try {
            await api("/api/gate/checkin", {
                method: "POST",
                body: JSON.stringify({ bookingId, action })
            });
            scanGateToken(token);
        } catch (err) {
            $("#gate-action-msg").textContent = err.message;
        }
    }

    // --- Admin Portal ---
    async function refreshAdminView() {
        if (!state.authUser || state.authUser.role !== "admin") return;
        const capDate = $("#admin-cap-date").value || todayStr();
        $("#admin-cap-date").value = capDate;
        try {
            const [verRes, grpRes, ovRes] = await Promise.all([
                api("/api/admin/verifications"),
                api("/api/admin/groups"),
                api(`/api/admin/overview?date=${encodeURIComponent(capDate)}`)
            ]);
            renderAdminVerifications(verRes.verifications || []);
            renderAdminGroups(grpRes.groups || []);
            renderAdminOverview(ovRes);
            populateAdminSettings(ovRes.settings);
        } catch (err) {
            console.error(err);
        }
    }

    function renderAdminVerifications(rows) {
        const tbody = $("#admin-verifications-tbody");
        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="8" class="helper-text">No school student verification records yet.</td></tr>`;
            return;
        }
        tbody.innerHTML = rows.map((r) => `
            <tr>
                <td class="mono">${esc(r.bookingId)}</td>
                <td>${esc(r.schoolName)}</td>
                <td><strong>${esc(r.studentName)}</strong></td>
                <td>${esc(r.classGrade)}</td>
                <td>
                    <span class="mono">${esc(r.schoolIdRef || "—")}</span>
                    <div class="helper-text">${esc(r.schoolIdType)}</div>
                    ${r.hasProofFile ? `<button type="button" class="btn btn-secondary btn-sm btn-view-proof" data-bid="${esc(r.bookingId)}" data-sid="${esc(r.studentId)}">View Proof</button>` : ""}
                </td>
                <td>${esc(r.visitDate)}</td>
                <td>
                    <span class="badge ${badgeClassForStatus(r.verificationStatus)}">${esc(r.verificationStatus)}</span>
                    ${r.correctionNote ? `<div class="helper-text">${esc(r.correctionNote)}</div>` : ""}
                </td>
                <td>
                    <div style="display: flex; gap: 0.35rem; flex-wrap: wrap;">
                        <button type="button" class="btn btn-success btn-sm btn-adm-ver" data-act="VERIFY" data-bid="${esc(r.bookingId)}" data-sid="${esc(r.studentId)}">VERIFY</button>
                        <button type="button" class="btn btn-danger btn-sm btn-adm-ver" data-act="REJECT" data-bid="${esc(r.bookingId)}" data-sid="${esc(r.studentId)}">REJECT</button>
                        <button type="button" class="btn btn-warn btn-sm btn-adm-ver" data-act="REQUEST CORRECTION" data-bid="${esc(r.bookingId)}" data-sid="${esc(r.studentId)}">REQUEST CORRECTION</button>
                        <button type="button" class="btn btn-secondary btn-sm btn-adm-ver" data-act="EXPIRE" data-bid="${esc(r.bookingId)}" data-sid="${esc(r.studentId)}">EXPIRE</button>
                    </div>
                </td>
            </tr>
        `).join("");

        $$(".btn-adm-ver").forEach((btn) => {
            btn.addEventListener("click", async () => {
                let note = "";
                if (btn.dataset.act === "REQUEST CORRECTION") {
                    note = window.prompt("Enter correction message for the coordinator:", "Please upload a clearer school-issued ID showing student name and school.") || "";
                } else if (btn.dataset.act === "REJECT") {
                    note = window.prompt("Reason for rejection (leave blank for default):", "School student eligibility could not be verified. Please contact the administrator.") || "";
                }
                await api("/api/admin/verifications/action", {
                    method: "POST",
                    body: JSON.stringify({
                        bookingId: btn.dataset.bid,
                        studentId: btn.dataset.sid,
                        action: btn.dataset.act,
                        note
                    })
                });
                refreshAdminView();
            });
        });

        $$(".btn-view-proof").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const res = await fetch(`/api/admin/proof/${encodeURIComponent(btn.dataset.bid)}/${encodeURIComponent(btn.dataset.sid)}`, {
                    headers: { "X-Auth-Token": state.authToken }
                });
                if (!res.ok) { alert("Unable to open proof file."); return; }
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                window.open(url, "_blank");
            });
        });
    }

    function renderAdminGroups(groups) {
        const tbody = $("#admin-groups-tbody");
        if (groups.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="helper-text">No school group bookings found.</td></tr>`;
            return;
        }
        tbody.innerHTML = groups.map((g) => `
            <tr>
                <td class="mono">${esc(g.bookingId)}</td>
                <td>
                    <strong>${esc(g.schoolDetails ? g.schoolDetails.schoolName : "—")}</strong>
                    <div class="helper-text">Coord: ${esc(g.contactName)}</div>
                </td>
                <td>${esc(g.visitDate)}<div class="helper-text">${esc(g.timeSlot)}</div></td>
                <td>Students: <strong>${g.schoolStudentCount}</strong> | Adults: <strong>${g.teacherAdultCount}</strong></td>
                <td><span class="badge ${badgeClassForStatus(g.approvalStatus)}">${esc(g.approvalStatus)}</span></td>
                <td><span class="badge ${badgeClassForStatus(g.checkInStatus)}">${esc(g.checkInStatus)}</span></td>
                <td>
                    <div style="display: flex; gap: 0.35rem; flex-wrap: wrap;">
                        ${g.approvalStatus === "PENDING_SPECIAL_CAPACITY"
                            ? `<button type="button" class="btn btn-success btn-sm btn-grp-act" data-bid="${esc(g.bookingId)}" data-act="APPROVE" data-cap="true">Approve + Special Capacity</button>`
                            : `<button type="button" class="btn btn-success btn-sm btn-grp-act" data-bid="${esc(g.bookingId)}" data-act="APPROVE" data-cap="false">Approve</button>`
                        }
                        <button type="button" class="btn btn-danger btn-sm btn-grp-act" data-bid="${esc(g.bookingId)}" data-act="REJECT" data-cap="false">Reject</button>
                    </div>
                </td>
            </tr>
        `).join("");

        $$(".btn-grp-act").forEach((btn) => {
            btn.addEventListener("click", async () => {
                try {
                    await api("/api/admin/groups/action", {
                        method: "POST",
                        body: JSON.stringify({
                            bookingId: btn.dataset.bid,
                            action: btn.dataset.act,
                            grantSpecialCapacity: btn.dataset.cap === "true"
                        })
                    });
                    refreshAdminView();
                } catch (err) {
                    alert(err.message);
                }
            });
        });
    }

    function renderAdminOverview(ov) {
        const ds = ov.dateStats;
        const cur = ov.settings.currencySymbol || "₹";
        $("#admin-kpi-grid").innerHTML = `
            <div class="kpi-card">
                <div class="kpi-label">Physical Occupancy (${esc(ds.visitDate)})</div>
                <div class="kpi-val">${ds.occupiedPhysical} / ${ds.effectivePhysicalCapacity}</div>
                <div class="helper-text">${ds.remainingPhysical} spaces remaining</div>
            </div>
            <div class="kpi-card">
                <div class="kpi-label">General Free Quota Used</div>
                <div class="kpi-val">${ds.usedGeneralQuota} / ${ds.generalFreeQuotaPerDay}</div>
                <div class="helper-text">${ds.remainingGeneralFreeQuota} free slots left</div>
            </div>
            <div class="kpi-card">
                <div class="kpi-label">Confirmed School Students</div>
                <div class="kpi-val">${ds.confirmedSchoolStudents}</div>
                <div class="helper-text">Separate from general free quota</div>
            </div>
            <div class="kpi-card">
                <div class="kpi-label">Pending Special Capacity</div>
                <div class="kpi-val">${ds.pendingSpecialSpaces}</div>
                <div class="helper-text">Awaiting admin approval</div>
            </div>
        `;

        $("#admin-bookings-tbody").innerHTML = (ov.bookings || []).map((b) => {
            const totalPeople = b.generalCount + b.collegeCount + b.otherCount + b.schoolStudentCount + b.teacherAdultCount;
            return `
                <tr>
                    <td class="mono">${esc(b.bookingId)}</td>
                    <td>${esc(b.bookingType)}<div class="helper-text">${esc(b.visitorCategory)}</div></td>
                    <td>${esc(b.visitDate)}<div class="helper-text">${esc(b.timeSlot)}</div></td>
                    <td>${totalPeople} <span class="helper-text">(Stu: ${b.schoolStudentCount})</span></td>
                    <td><strong>${cur}${b.pricing ? b.pricing.totalAmount : 0}</strong></td>
                    <td><span class="badge ${badgeClassForStatus(b.approvalStatus)}">${esc(b.approvalStatus)}</span></td>
                    <td><span class="badge ${badgeClassForStatus(b.checkInStatus)}">${esc(b.checkInStatus)}</span></td>
                </tr>
            `;
        }).join("");

        $("#admin-audit-tbody").innerHTML = (ov.auditLogs || []).map((l) => `
            <tr>
                <td class="mono">${esc(l.timestamp.slice(0, 19).replace("T", " "))}</td>
                <td>${esc(l.actor)}</td>
                <td><span class="badge badge-neutral">${esc(l.action)}</span></td>
                <td>${esc(l.details)}</td>
            </tr>
        `).join("");
    }

    function populateAdminSettings(s) {
        $("#set-campus-name").value = s.campusName;
        $("#set-general-quota").value = s.generalFreeQuotaPerDay;
        $("#set-general-price").value = s.generalPriceAfterQuota;
        $("#set-school-price").value = s.schoolStudentPrice;
        $("#set-max-capacity").value = s.maxPhysicalCapacityPerDay;
        $("#set-max-group").value = s.maxSchoolGroupSize;
        $("#set-school-id-req").value = String(!!s.schoolIdRequired);
        $("#set-school-ver-req").value = String(!!s.schoolStudentVerificationRequired);
        $("#set-teacher-mode").value = s.teacherPricingMode;
        $("#set-teacher-custom").value = s.teacherCustomPrice;
        $("#set-group-approval").value = s.schoolGroupApprovalMode;
        $("#set-extra-cap-allow").value = String(!!s.allowSchoolGroupExtraCapacity);
        $("#set-extra-cap-limit").value = s.schoolGroupExtraCapacityLimit;
        $("#set-csv-upload").value = String(!!s.allowGroupCsvUpload);
        $("#set-retention-days").value = s.studentIdRetentionDays;
    }

    const CENTRES_DATA = {
        sdc: {
            tag: "Aerospace & Skill India Initiative",
            title: "HAL-IISc Skill Development Centre (SDC)",
            desc: "Established jointly by Hindustan Aeronautics Limited (HAL) and IISc Bengaluru under HAL's CSR outlay (~₹73.7 Cr), the SDC bridges high-tech skill gaps in aerospace, precision manufacturing, embedded electronics, and IoT.",
            chips: [
                { label: "Facility Area", val: "75,000 sq. ft." },
                { label: "Auditorium", val: "250 Seats" },
                { label: "Trainee Hostel", val: "100+ Rooms" },
                { label: "Core Focus", val: "Aerospace, IoT & Mfg" }
            ],
            img: "/assets/iisc-challakere-gate.jpg",
            ctaText: "Book SDC / Campus Visit →",
            ctaMode: "INDIVIDUAL"
        },
        tdc: {
            tag: "National STEM Educator & Outreach Hub",
            title: "Talent Development Centre (TDC)",
            desc: "A flagship national training centre dedicated to empowering high-school and undergraduate science and mathematics educators with hands-on experimental laboratories, workshops, and student outreach programs.",
            chips: [
                { label: "Target Audience", val: "Science Teachers & Students" },
                { label: "Workshops", val: "Physics, Chem, Bio & Math" },
                { label: "Distinguished Visit", val: "Dr. A.P.J. Abdul Kalam" },
                { label: "School Entry Fee", val: "₹0 FREE (Valid ID)" }
            ],
            img: "/assets/tdc-kalam.jpg",
            ctaText: "Register School Group Visit (FREE) →",
            ctaMode: "SCHOOL_GROUP"
        },
        cbelt: {
            tag: "Green Engineering & Climate Science",
            title: "Sustainable Tech & C-BELT",
            desc: "Demonstrates low-carbon construction, compressed-earth and natural stone vaulted architecture, solar thermal/PV testing, bio-energy systems, and climate observatory research across the 1,500-acre campus.",
            chips: [
                { label: "Campus Area", val: "1,500 Acres" },
                { label: "Location", val: "Kudapura, Challakere" },
                { label: "Research Focus", val: "Bio-Energy & Low Carbon" },
                { label: "Architecture", val: "Vaulted Stone & Mud" }
            ],
            img: "/assets/campus-research.jpg",
            ctaText: "Schedule Study Tour →",
            ctaMode: "INDIVIDUAL"
        },
        school: {
            tag: "Verified School Student Exemption",
            title: "School Free-Entry & Group QR Program",
            desc: "School students presenting valid school-issued IDs receive ₹0 FREE entry—completely separate from the daily 100-person general free quota—with single Group QR check-in and strict student ID privacy protection.",
            chips: [
                { label: "School Student Fee", val: "₹0 FREE" },
                { label: "General Free Quota", val: "100 / Day (Separate)" },
                { label: "ID Proof Policy", val: "School ID Only (No Aadhaar)" },
                { label: "Gate Pass", val: "Group QR + Optional Individual" }
            ],
            img: "/assets/challakere-entrance.jpg",
            ctaText: "Register School Group Now →",
            ctaMode: "SCHOOL_GROUP"
        }
    };

    const GALLERY_ITEMS = [
        {
            src: "/assets/iisc-challakere-gate.jpg",
            title: "IISc Challakere Main Campus Entrance",
            desc: "Gateway to the 1,500-acre science & technology hub in Kudapura village, Challakere taluk, Chitradurga district."
        },
        {
            src: "/assets/campus-research.jpg",
            title: "Sustainable Architecture & C-BELT Facility",
            desc: "Vaulted compressed-earth brick and natural stone research structures demonstrating low-carbon engineering at Challakere."
        },
        {
            src: "/assets/tdc-kalam.jpg",
            title: "Talent Development Centre (TDC) Heritage",
            desc: "Former President Dr. A.P.J. Abdul Kalam inspecting experimental science apparatus with educators at the Challakere TDC."
        },
        {
            src: "/assets/challakere-entrance.jpg",
            title: "IISc Institutional Seal & Campus Plaza",
            desc: "Authorized visitors and school groups check in via Group QR passes at the Main Gate Security Desk."
        }
    ];

    let currentGalleryIdx = 0;

    function renderCentreDetail(key) {
        const c = CENTRES_DATA[key] || CENTRES_DATA.sdc;
        const body = $("#centre-detail-body");
        if (!body) return;
        body.innerHTML = `
            <div>
                <span class="badge badge-verified" style="margin-bottom: 0.45rem;">${esc(c.tag)}</span>
                <h3 style="margin: 0.2rem 0 0.5rem; font-size: 1.2rem;">${esc(c.title)}</h3>
                <p style="margin: 0; color: var(--text-muted); font-size: 0.92rem;">${esc(c.desc)}</p>
                <div class="centre-highlights">
                    ${c.chips.map((ch) => `<div class="centre-chip"><span>${esc(ch.label)}</span><strong>${esc(ch.val)}</strong></div>`).join("")}
                </div>
                <button type="button" class="btn btn-primary" id="btn-centre-cta">${esc(c.ctaText)}</button>
            </div>
            <div>
                <img src="${esc(c.img)}" alt="${esc(c.title)}" class="centre-photo">
            </div>
        `;
        $("#btn-centre-cta").addEventListener("click", () => {
            switchView("book");
            setBookingMode(c.ctaMode);
            window.scrollTo({ top: 0, behavior: "smooth" });
        });
    }

    function openGalleryLightbox(idx) {
        currentGalleryIdx = (idx + GALLERY_ITEMS.length) % GALLERY_ITEMS.length;
        const item = GALLERY_ITEMS[currentGalleryIdx];
        $("#lb-img").src = item.src;
        $("#lb-img").alt = item.title;
        $("#lb-title").textContent = item.title;
        $("#lb-desc").textContent = item.desc;
        $("#gallery-lightbox").classList.remove("hidden");
    }

    async function refreshHeroEstimator() {
        const dEl = $("#hq-date");
        if (!dEl) return;
        const visitDate = dEl.value || todayStr(0);
        const generalCount = Math.max(0, parseInt($("#hq-general").value || "0", 10));
        const schoolStudentCount = Math.max(0, parseInt($("#hq-school").value || "0", 10));
        try {
            const q = await api("/api/quote", {
                method: "POST",
                body: JSON.stringify({
                    visitDate,
                    bookingType: generalCount === 0 && schoolStudentCount > 0 ? "SCHOOL_GROUP" : "INDIVIDUAL",
                    generalCount,
                    collegeCount: 0,
                    otherCount: 0,
                    schoolStudentCount,
                    teacherAdultCount: 0,
                    students: []
                })
            });
            const cur = q.currencySymbol || "₹";
            $("#hq-cap-rem").textContent = `${q.dateStats.remainingPhysical} / ${q.dateStats.effectivePhysicalCapacity}`;
            $("#hq-quota-rem").textContent = `${q.dateStats.remainingGeneralFreeQuota} / ${q.dateStats.generalFreeQuotaPerDay}`;
            $("#hq-school-cost").textContent = `FREE (${cur}${q.schoolStudentAmount})`;
            $("#hq-total").textContent = `${cur}${q.totalAmount}`;
            const warn = $("#hq-cap-warn");
            if (q.capacityExceeded) {
                warn.textContent = q.capacityMessage;
                warn.classList.remove("hidden");
            } else {
                warn.classList.add("hidden");
            }
        } catch {}
    }

    // --- Event Wiring ---
    async function refreshHeroStats() {
        try {
            const st = await api(`/api/availability?date=${encodeURIComponent(todayStr(0))}`);
            if ($("#hero-stat-cap")) {
                $("#hero-stat-cap").textContent = `${st.occupiedPhysical} / ${st.effectivePhysicalCapacity}`;
                $("#hero-stat-cap-sub").textContent = `${st.remainingPhysical} physical spaces remaining today`;
            }
            if ($("#hero-stat-quota")) {
                $("#hero-stat-quota").textContent = `${st.usedGeneralQuota} / ${st.generalFreeQuotaPerDay}`;
            }
        } catch {}
    }

    function initEvents() {
        $$(".nav-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
                switchView(btn.dataset.view);
                if (btn.dataset.view === "home") {
                    refreshHeroStats();
                    refreshHeroEstimator();
                }
            });
        });

        // Hero Landing CTAs & Interactive Controls
        const btnHeroGroup = $("#hero-btn-book-group");
        if (btnHeroGroup) {
            btnHeroGroup.addEventListener("click", () => {
                switchView("book");
                setBookingMode("SCHOOL_GROUP");
                window.scrollTo({ top: 0, behavior: "smooth" });
            });
        }
        const btnHeroGen = $("#hero-btn-book-general");
        if (btnHeroGen) {
            btnHeroGen.addEventListener("click", () => {
                switchView("book");
                setBookingMode("INDIVIDUAL");
                window.scrollTo({ top: 0, behavior: "smooth" });
            });
        }
        const btnHeroCta = $("#hero-btn-book-cta");
        if (btnHeroCta) {
            btnHeroCta.addEventListener("click", () => {
                switchView("book");
                window.scrollTo({ top: 0, behavior: "smooth" });
            });
        }
        const btnHeroLookup = $("#hero-btn-lookup");
        if (btnHeroLookup) {
            btnHeroLookup.addEventListener("click", () => {
                switchView("lookup");
                window.scrollTo({ top: 0, behavior: "smooth" });
            });
        }
        const btnScrollDetails = $("#hero-btn-scroll-details");
        if (btnScrollDetails) {
            btnScrollDetails.addEventListener("click", () => {
                const anchor = $("#home-details-anchor");
                if (anchor) anchor.scrollIntoView({ behavior: "smooth" });
            });
        }

        // Hero Quick Estimator
        if ($("#hq-date")) {
            $("#hq-date").value = todayStr(0);
            ["#hq-date", "#hq-general", "#hq-school"].forEach((s) => $(s).addEventListener("input", refreshHeroEstimator));
            $$(".hero-preset-btn").forEach((b) => {
                b.addEventListener("click", () => {
                    $$(".hero-preset-btn").forEach((x) => x.classList.remove("active"));
                    b.classList.add("active");
                    $("#hq-date").value = todayStr(parseInt(b.dataset.offset, 10));
                    refreshHeroEstimator();
                });
            });
            $("#hq-proceed-btn").addEventListener("click", () => {
                const d = $("#hq-date").value || todayStr(0);
                const g = Math.max(0, parseInt($("#hq-general").value || "0", 10));
                const sc = Math.max(0, parseInt($("#hq-school").value || "0", 10));
                $("#visit-date").value = d;
                switchView("book");
                if (g === 0 && sc > 0) {
                    setBookingMode("SCHOOL_GROUP");
                    $("#sg-num-students").value = sc;
                    syncGroupStudentRows();
                } else {
                    setBookingMode("INDIVIDUAL");
                    $("#count-general").value = g;
                    $("#count-school").value = sc;
                    syncIndividualStudentRows();
                }
                refreshQuote();
                window.scrollTo({ top: 0, behavior: "smooth" });
            });
        }

        // Campus Centres Explorer Tabs
        $$(".centre-tab-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
                $$(".centre-tab-btn").forEach((b) => b.classList.remove("active"));
                btn.classList.add("active");
                renderCentreDetail(btn.dataset.centre);
            });
        });
        renderCentreDetail("sdc");

        // Interactive Gallery Lightbox
        $$(".gallery-card").forEach((card) => {
            card.addEventListener("click", () => openGalleryLightbox(parseInt(card.dataset.galleryIdx || "0", 10)));
        });
        if ($("#lb-close")) {
            $("#lb-close").addEventListener("click", () => $("#gallery-lightbox").classList.add("hidden"));
            $("#lb-prev").addEventListener("click", () => openGalleryLightbox(currentGalleryIdx - 1));
            $("#lb-next").addEventListener("click", () => openGalleryLightbox(currentGalleryIdx + 1));
            $("#gallery-lightbox").addEventListener("click", (e) => {
                if (e.target.id === "gallery-lightbox") $("#gallery-lightbox").classList.add("hidden");
            });
            document.addEventListener("keydown", (e) => {
                if (e.key === "Escape" && !$("#gallery-lightbox").classList.contains("hidden")) {
                    $("#gallery-lightbox").classList.add("hidden");
                }
            });
        }

        // FAQ Accordion
        $$(".faq-q").forEach((qBtn) => {
            qBtn.addEventListener("click", () => {
                const ans = qBtn.nextElementSibling;
                const isOpen = !ans.classList.contains("hidden");
                ans.classList.toggle("hidden", isOpen);
                qBtn.setAttribute("aria-expanded", String(!isOpen));
                qBtn.querySelector("span:last-child").textContent = isOpen ? "▸" : "▾";
            });
        });

        $("#mode-individual").addEventListener("click", () => setBookingMode("INDIVIDUAL"));
        $("#mode-school-group").addEventListener("click", () => setBookingMode("SCHOOL_GROUP"));

        $$(".category-card").forEach((card) => {
            card.addEventListener("click", () => {
                $$(".category-card").forEach((c) => c.classList.remove("active"));
                card.classList.add("active");
                state.selectedCategory = card.dataset.cat;
                // Helpful default count adjustment when clicking a category if everything else is 0/1
                if (state.selectedCategory === "School Student" && parseInt($("#count-school").value || "0", 10) === 0) {
                    $("#count-school").value = "1";
                    if (parseInt($("#count-general").value || "0", 10) === 1) $("#count-general").value = "0";
                    syncIndividualStudentRows();
                } else if (state.selectedCategory === "College/University Student" && parseInt($("#count-college").value || "0", 10) === 0) {
                    $("#count-college").value = "1";
                    if (parseInt($("#count-general").value || "0", 10) === 1) $("#count-general").value = "0";
                } else if (state.selectedCategory === "Other" && parseInt($("#count-other").value || "0", 10) === 0) {
                    $("#count-other").value = "1";
                    if (parseInt($("#count-general").value || "0", 10) === 1) $("#count-general").value = "0";
                }
                refreshQuote();
            });
        });

        ["#visit-date", "#count-general", "#count-college", "#count-other", "#sg-num-teachers"].forEach((sel) => {
            $(sel).addEventListener("input", refreshQuote);
        });

        $("#count-school").addEventListener("input", () => {
            syncIndividualStudentRows();
            refreshQuote();
        });

        $("#sg-num-students").addEventListener("input", () => {
            syncGroupStudentRows();
            refreshQuote();
        });

        $("#chk-request-special-capacity").addEventListener("change", () => {
            if (state.lastQuote) renderQuoteSummary(state.lastQuote);
        });

        $("#btn-add-student-row").addEventListener("click", () => {
            state.students.push(makeBlankStudent(state.students.length));
            if (state.students.length > parseInt($("#sg-num-students").value || "0", 10)) {
                $("#sg-num-students").value = state.students.length;
            }
            renderStudentRows();
            refreshQuote();
        });

        $("#btn-download-csv-template").addEventListener("click", () => {
            const csv = [
                "Student Name,Class/Grade,School ID Type,School ID Reference",
                "Riya Menon,Grade 8,Current School Identity Card,SCH-2026-101",
                "Arjun Rao,Grade 9,School-Issued Student ID,SCH-2026-102"
            ].join("\n");
            const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = "school_student_list_template.csv";
            a.click();
        });

        $("#csv-student-upload").addEventListener("change", async (e) => {
            const f = e.target.files[0];
            if (!f) return;
            try {
                await handleStudentListFile(f);
            } catch (err) {
                alert(err.message);
            }
            e.target.value = "";
        });

        $("#btn-submit-booking").addEventListener("click", submitBooking);

        // Lookup
        $("#btn-lookup-booking").addEventListener("click", () => {
            lookupBooking($("#lookup-booking-id").value, $("#lookup-contact").value);
        });
        $$(".demo-lookup-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
                $("#lookup-booking-id").value = btn.dataset.id;
                $("#lookup-contact").value = "";
                lookupBooking(btn.dataset.id, "");
            });
        });

        // Auth & Gate
        $("#btn-gate-login").addEventListener("click", () => {
            performLogin($("#gate-user").value.trim(), $("#gate-pass").value, "#gate-login-err");
        });
        $("#btn-admin-login").addEventListener("click", () => {
            performLogin($("#admin-user").value.trim(), $("#admin-pass").value, "#admin-login-err");
        });
        $("#btn-logout").addEventListener("click", async () => {
            try { await api("/api/auth/logout", { method: "POST" }); } catch {}
            state.authToken = "";
            state.authUser = null;
            sessionStorage.removeItem("cvb_token");
            updateAuthUI();
        });

        $("#btn-gate-scan").addEventListener("click", () => scanGateToken($("#gate-qr-input").value));
        $$(".gate-quick-scan").forEach((btn) => {
            btn.addEventListener("click", () => {
                $("#gate-qr-input").value = btn.dataset.token;
                scanGateToken(btn.dataset.token);
            });
        });

        // Admin subtabs
        $$(".admin-tab-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
                $$(".admin-tab-btn").forEach((b) => {
                    b.classList.toggle("btn-primary", b === btn);
                    b.classList.toggle("btn-secondary", b !== btn);
                });
                $$(".admin-tab-panel").forEach((p) => p.classList.toggle("hidden", p.id !== `atab-${btn.dataset.atab}`));
            });
        });

        $("#btn-refresh-verifications").addEventListener("click", refreshAdminView);
        $("#admin-cap-date").addEventListener("change", refreshAdminView);

        $("#admin-settings-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const msg = $("#settings-save-msg");
            msg.textContent = "Saving...";
            try {
                const payload = {
                    campusName: $("#set-campus-name").value.trim(),
                    generalFreeQuotaPerDay: parseInt($("#set-general-quota").value, 10),
                    generalPriceAfterQuota: parseInt($("#set-general-price").value, 10),
                    schoolStudentPrice: parseInt($("#set-school-price").value, 10),
                    maxPhysicalCapacityPerDay: parseInt($("#set-max-capacity").value, 10),
                    maxSchoolGroupSize: parseInt($("#set-max-group").value, 10),
                    schoolIdRequired: $("#set-school-id-req").value === "true",
                    schoolStudentVerificationRequired: $("#set-school-ver-req").value === "true",
                    teacherPricingMode: $("#set-teacher-mode").value,
                    teacherCustomPrice: parseInt($("#set-teacher-custom").value, 10),
                    schoolGroupApprovalMode: $("#set-group-approval").value,
                    allowSchoolGroupExtraCapacity: $("#set-extra-cap-allow").value === "true",
                    schoolGroupExtraCapacityLimit: parseInt($("#set-extra-cap-limit").value, 10),
                    allowGroupCsvUpload: $("#set-csv-upload").value === "true",
                    studentIdRetentionDays: parseInt($("#set-retention-days").value, 10)
                };
                await api("/api/admin/settings", { method: "PUT", body: JSON.stringify(payload) });
                await loadConfig();
                await refreshQuote();
                await refreshAdminView();
                msg.textContent = "Settings saved and applied live.";
            } catch (err) {
                msg.textContent = err.message;
            }
        });

        const credForm = $("#admin-credentials-form");
        if (credForm) {
            credForm.addEventListener("submit", async (e) => {
                e.preventDefault();
                const msg = $("#cred-save-msg");
                const pw = $("#cred-password").value;
                const cf = $("#cred-confirm").value;
                if (pw !== cf) {
                    msg.textContent = "Passwords do not match.";
                    return;
                }
                msg.textContent = "Updating...";
                try {
                    const res = await api("/api/admin/credentials", {
                        method: "PUT",
                        body: JSON.stringify({
                            role: $("#cred-role").value,
                            username: $("#cred-username").value.trim(),
                            password: pw
                        })
                    });
                    credForm.reset();
                    msg.textContent = res.message || "Credentials updated successfully.";
                } catch (err) {
                    msg.textContent = err.message;
                }
            });
        }

        $("#btn-purge-expired").addEventListener("click", async () => {
            const res = await api("/api/admin/privacy/purge", { method: "POST" });
            $("#purge-result-msg").textContent = `Purged ${res.purgedCount} student ID records older than ${res.cutoffDate}.`;
            refreshAdminView();
        });
    }

    async function bootstrap() {
        $("#visit-date").value = todayStr(0);
        $("#admin-cap-date").value = todayStr(0);
        initEvents();
        await loadConfig();
        await restoreAuth();
        await Promise.all([refreshQuote(), refreshHeroStats(), refreshHeroEstimator()]);
    }

    bootstrap().catch((err) => console.error("Bootstrap error:", err));
})();
