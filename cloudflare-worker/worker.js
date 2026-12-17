export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const json = (data, status = 200, extra = {}) =>
      Response.json(data, {
        status,
        headers: { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", ...extra }
      });

    const isImageKey = (key) => /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(key) && !key.startsWith("__iml_");
    const dataKey = "__iml_admin_data.json";

    // Public image delivery. Internal dashboard data is never publicly served as an image.
    if (request.method === "GET" && url.pathname.startsWith("/photo/")) {
      let key;
      try { key = decodeURIComponent(url.pathname.slice(7)); } catch { return new Response("Not found", { status: 404 }); }
      if (!key || key.includes("..") || key.startsWith("__iml_")) return new Response("Not found", { status: 404 });
      const object = await env.PHOTOS.get(key);
      if (!object) return new Response("Not found", { status: 404 });
      return new Response(object.body, {
        headers: {
          "Content-Type": object.httpMetadata?.contentType || "image/jpeg",
          "Cache-Control": "public, max-age=86400",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }

    // Public website gallery feed. Only image objects are exposed.
    if (url.pathname === "/api/gallery" && request.method === "GET") {
      const result = await env.PHOTOS.list({ limit: 100 });
      let homepageSlides = Array(6).fill("");
      let photoFolders = [];
      let photoAssignments = {};
      try {
        const dataObject = await env.PHOTOS.get(dataKey);
        if (dataObject) {
          const saved = await dataObject.json();
          if (Array.isArray(saved.homepageSlides)) homepageSlides = Array.from({length:6}, (_,i) => String(saved.homepageSlides[i] || ""));
          if (Array.isArray(saved.photoFolders)) photoFolders = saved.photoFolders.filter(f => f && typeof f.id === "string" && typeof f.name === "string").map(f => ({id:f.id,name:f.name}));
          if (saved.photoAssignments && typeof saved.photoAssignments === "object") photoAssignments = saved.photoAssignments;
        }
      } catch {}
      const photoObjects = result.objects.filter(o => isImageKey(o.key));
      const validKeys = new Set(photoObjects.map(o => o.key));
      homepageSlides = homepageSlides.map(key => validKeys.has(key) ? key : "");
      return Response.json({
        photos: photoObjects.map(o => ({
          key: o.key,
          url: `${url.origin}/photo/${encodeURIComponent(o.key)}`,
          uploaded: o.uploaded
        })),
        homepageSlides,
        photoFolders,
        photoAssignments
      }, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=60",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }

    // Public content feed for the website. Projects are public; only approved
    // testimonials are returned. The website can consume this at /api/content.
    if (url.pathname === "/api/content" && request.method === "GET") {
      const object = await env.PHOTOS.get(dataKey);
      if (!object) return Response.json({ projects: [], testimonials: [] }, {
        headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=60" }
      });
      try {
        const data = await object.json();
        return Response.json({
          projects: Array.isArray(data.projects) ? data.projects : [],
          homepageSlides: Array.isArray(data.homepageSlides) ? data.homepageSlides.slice(0, 6) : [],
          testimonials: Array.isArray(data.testimonials) ? data.testimonials.filter(t => t.approved === true) : []
        }, {
          headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=60" }
        });
      } catch {
        return json({ error: "Content unavailable" }, 500);
      }
    }

    // Public quote-enquiry intake. Only the IML website origin may submit.
    if (url.pathname === "/api/enquiries") {
      const origin = request.headers.get("Origin") || "";
      const allowedOrigin = "https://imldecoratingservices.com";
      const cors = origin === allowedOrigin ? {
        "Access-Control-Allow-Origin": allowedOrigin,
        "Vary": "Origin"
      } : {};
      if (request.method === "OPTIONS") {
        if (origin !== allowedOrigin) return json({ error: "Origin not allowed" }, 403);
        return new Response(null, { status: 204, headers: {
          ...cors,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "86400"
        }});
      }
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, cors);
      if (origin !== allowedOrigin) return json({ error: "Origin not allowed" }, 403);
      let body;
      try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400, cors); }
      const clean = value => String(value ?? "").trim().slice(0, 4000);
      const enquiry = {
        id: crypto.randomUUID(),
        name: clean(body.name).slice(0, 120),
        email: clean(body.email).slice(0, 254),
        phone: clean(body.phone).slice(0, 60),
        type: clean(body.type).slice(0, 120),
        location: clean(body.location).slice(0, 160),
        details: clean(body.details),
        receivedAt: new Date().toISOString()
      };
      if (!enquiry.name || !enquiry.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(enquiry.email) || !enquiry.details) {
        return json({ error: "Please provide a valid name, email and project description." }, 400, cors);
      }
      const object = await env.PHOTOS.get(dataKey);
      let data = { projects: [], testimonials: [], enquiries: [], income: [], expenses: [] };
      if (object) {
        try { data = await object.json(); } catch { return json({ error: "Dashboard data could not be read. No data was changed." }, 500, cors); }
      }
      data.projects = Array.isArray(data.projects) ? data.projects : [];
      data.testimonials = Array.isArray(data.testimonials) ? data.testimonials : [];
      data.enquiries = Array.isArray(data.enquiries) ? data.enquiries : [];
      data.income = Array.isArray(data.income) ? data.income : [];
      data.expenses = Array.isArray(data.expenses) ? data.expenses : [];
      data.enquiries.unshift(enquiry);
      data.enquiries = data.enquiries.slice(0, 500);
      await env.PHOTOS.put(dataKey, JSON.stringify(data), {
        httpMetadata: { contentType: "application/json; charset=utf-8" }
      });
      return json({ success: true, id: enquiry.id }, 200, cors);
    }

    // All dashboard pages and management APIs live beneath /admin so the
    // hostname/path Access application protects both the UI and its APIs.
    if (url.pathname === "/admin" || url.pathname === "/admin/") {
      if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
      return new Response(PAGE, {
        headers: {
          "Content-Type": "text/html;charset=UTF-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "same-origin"
        }
      });
    }

    if (url.pathname.startsWith("/admin/api/")) {
      // Cloudflare Access authenticates the /admin* path before requests reach
      // this Worker. Check the validated Access identity again as defence in depth.
      let identity = null;
      try { identity = await ctx?.access?.getIdentity?.(); } catch {}
      if (!identity?.email || identity.email.toLowerCase() !== "imldecoratingservices@gmail.com") {
        return json({ error: "Unauthorised" }, 401);
      }

      if (url.pathname === "/admin/api/photos" && request.method === "GET") {
        const result = await env.PHOTOS.list({ limit: 100 });
        return json({
          photos: result.objects.filter(o => isImageKey(o.key)).map(o => ({
            key: o.key,
            url: `/photo/${encodeURIComponent(o.key)}`,
            size: o.size,
            uploaded: o.uploaded
          }))
        });
      }

      if (url.pathname === "/admin/api/upload" && request.method === "POST") {
        const form = await request.formData();
        const files = form.getAll("photos");
        const uploaded = [];
        const rejected = [];
        for (const file of files) {
          if (!file || typeof file === "string" || !file.type?.startsWith("image/") || file.size > 15 * 1024 * 1024) {
            rejected.push(file?.name || "Unsupported file");
            continue;
          }
          const extension = ({
            "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
            "image/gif": "gif", "image/heic": "heic", "image/heif": "heif"
          })[file.type];
          if (!extension) { rejected.push(file.name); continue; }
          const key = `${crypto.randomUUID()}.${extension}`;
          await env.PHOTOS.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
          uploaded.push(key);
        }
        return json({ uploaded, rejected });
      }

      if (url.pathname === "/admin/api/delete" && request.method === "POST") {
        let body;
        try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
        const key = body?.key;
        if (!key || key.includes("..") || key.includes("/") || !isImageKey(key)) return json({ error: "Invalid key" }, 400);
        await env.PHOTOS.delete(key);
        const savedObject = await env.PHOTOS.get(dataKey);
        if (savedObject) {
          try {
            const saved = await savedObject.json();
            if (saved.photoAssignments) delete saved.photoAssignments[key];
            if (Array.isArray(saved.homepageSlides)) saved.homepageSlides = saved.homepageSlides.map(value => value === key ? "" : value);
            await env.PHOTOS.put(dataKey, JSON.stringify(saved), { httpMetadata: { contentType: "application/json; charset=utf-8" } });
          } catch {}
        }
        return json({ success: true });
      }

      if (url.pathname === "/admin/api/data" && request.method === "GET") {
        const object = await env.PHOTOS.get(dataKey);
        if (!object) return json({ projects: [], photoFolders: [], photoAssignments: {}, homepageSlides: Array(6).fill(""), testimonials: [], enquiries: [], income: [], expenses: [] });
        try {
          const data = await object.json();
          return json({
            projects: Array.isArray(data.projects) ? data.projects : [],
            photoFolders: Array.isArray(data.photoFolders) ? data.photoFolders : [],
            photoAssignments: data.photoAssignments && typeof data.photoAssignments === "object" ? data.photoAssignments : {},
            homepageSlides: Array.isArray(data.homepageSlides) ? data.homepageSlides.slice(0, 6) : [],
            testimonials: Array.isArray(data.testimonials) ? data.testimonials : [],
            enquiries: Array.isArray(data.enquiries) ? data.enquiries : [],
            income: Array.isArray(data.income) ? data.income : [],
            expenses: Array.isArray(data.expenses) ? data.expenses : []
          });
        } catch {
          return json({ error: "Dashboard data could not be read. Existing photos are safe." }, 500);
        }
      }

      if (url.pathname === "/admin/api/data" && request.method === "PUT") {
        let data;
        try { data = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
        const safe = {
          projects: Array.isArray(data.projects) ? data.projects.slice(0, 100) : [],
          photoFolders: Array.isArray(data.photoFolders) ? data.photoFolders.slice(0, 200) : [],
          photoAssignments: data.photoAssignments && typeof data.photoAssignments === "object" ? data.photoAssignments : {},
          homepageSlides: Array.from({length:6}, (_,i) => String(Array.isArray(data.homepageSlides) ? data.homepageSlides[i] || "" : "")),
          testimonials: Array.isArray(data.testimonials) ? data.testimonials.slice(0, 100) : [],
          enquiries: Array.isArray(data.enquiries) ? data.enquiries.slice(0, 500) : [],
          income: Array.isArray(data.income) ? data.income.slice(0, 1000) : [],
          expenses: Array.isArray(data.expenses) ? data.expenses.slice(0, 1000) : []
        };
        await env.PHOTOS.put(dataKey, JSON.stringify(safe), {
          httpMetadata: { contentType: "application/json; charset=utf-8" }
        });
        return json({ success: true });
      }

      return json({ error: "Not found" }, 404);
    }

    // The old password-protected API routes are intentionally not retained.
    return new Response("Not found", { status: 404 });
  }
};

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#101e36">
<title>IML Admin Dashboard</title>
<style>
:root{--navy:#101e36;--navy2:#182b49;--gold:#c5a15b;--ink:#1c2635;--muted:#718096;--line:#e7eaf0;--bg:#f4f6f9;--white:#fff;--red:#a83b3b;--green:#28734f}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif}
header{background:linear-gradient(120deg,var(--navy),var(--navy2));color:#fff;padding:23px 18px 20px}
.top{max-width:1100px;margin:auto;display:flex;align-items:center;justify-content:space-between;gap:12px}
.brand{font-size:17px;font-weight:800;letter-spacing:1.2px;color:#e0c17e}.sub{font-size:12px;color:#c8d0dc;margin-top:5px}
.secure{font-size:11px;color:#e8d7ad;border:1px solid #8b7548;border-radius:30px;padding:7px 10px;white-space:nowrap}
main{max-width:1100px;margin:22px auto;padding:0 14px 40px}
.tabs{display:flex;gap:7px;overflow:auto;padding:5px 0 14px;scrollbar-width:none}.tabs button{flex:0 0 auto;background:#fff;color:#526174;border:1px solid var(--line);padding:11px 14px;border-radius:10px;font-weight:650}.tabs button.active{background:var(--navy);color:#fff;border-color:var(--navy)}
.panel{display:none}.panel.active{display:block}
.card{background:#fff;border:1px solid var(--line);border-radius:15px;padding:17px;margin-bottom:15px;box-shadow:0 4px 16px #15243b08}
h2{font-size:18px;margin:0 0 7px;color:var(--navy)}h3{font-size:15px;margin:0 0 12px}.muted{color:var(--muted);font-size:13px;line-height:1.5}
.stats{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}.stat{background:#f7f8fa;border-radius:12px;padding:15px}.stat strong{display:block;font-size:25px;color:var(--navy)}.stat span{font-size:12px;color:var(--muted)}
button,input,textarea,select{font:inherit}button{cursor:pointer;border:0;border-radius:9px;padding:11px 14px;background:var(--navy);color:#fff;font-weight:650}button.gold{background:var(--gold);color:#17243a}button.light{background:#eef1f5;color:#344256}button.danger{background:#fff0f0;color:var(--red)}button:disabled{opacity:.5}
input,textarea,select{width:100%;padding:12px;border:1px solid #dce1e8;border-radius:9px;background:#fff;color:var(--ink);margin:6px 0 12px}textarea{min-height:88px;resize:vertical}label{font-size:12px;font-weight:700;color:#536174}
.actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.upload{border:2px dashed #d4dbe5;background:#fafbfd;border-radius:12px;padding:16px;text-align:center}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.photo,.item{border:1px solid var(--line);border-radius:11px;overflow:hidden;background:#fff;min-width:0}.photo img{width:100%;height:135px;object-fit:cover;display:block;background:#eef1f5}.photo .info,.item .info{padding:10px}.filename{font-size:11px;color:var(--muted);overflow-wrap:anywhere;margin-bottom:8px}.item{padding:12px}
.folder-list{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.folder-chip{background:#f4f6f9;border:1px solid var(--line);border-radius:10px;padding:8px 11px;font-size:13px;color:var(--ink)}
.folder-card{padding:18px}.upload select{min-width:190px;max-width:100%;padding:12px;border:1px solid var(--line);border-radius:10px;background:#fff;color:var(--ink)}@media(max-width:600px){.upload{display:flex;flex-direction:column;align-items:stretch}.upload input,.upload select,.upload button{width:100%;max-width:100%}}.folder-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.folder-heading .muted{margin:5px 0 0;max-width:520px}.folder-total{flex:0 0 auto;background:#f5f2ea;color:#80652f;border-radius:20px;padding:6px 10px;font-size:11px;font-weight:700;white-space:nowrap}.folder-create{display:flex;align-items:center;gap:8px;margin:16px 0 13px;padding:10px;background:#f7f8fa;border:1px solid var(--line);border-radius:12px}.folder-create input{margin:0;min-width:0;flex:1;background:#fff}.folder-create button{flex:0 0 auto;white-space:nowrap}.folder-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:0 0 16px}.folder-chip{display:flex;align-items:center;gap:6px;width:100%;min-width:0;text-align:left;background:#fff;border:1px solid var(--line);border-radius:10px;padding:6px;font-size:12px;color:var(--ink);font-weight:600}.folder-chip.active{border-color:var(--gold);background:#fbf8f0}.folder-select{display:flex;align-items:center;justify-content:space-between;gap:6px;flex:1;min-width:0;padding:5px;border:0;background:transparent;color:inherit;text-align:left;font:inherit}.folder-chip .folder-name{overflow-wrap:anywhere}.folder-chip .folder-count{flex:0 0 auto;color:var(--muted);font-size:11px;font-weight:500}.folder-rename{flex:0 0 auto;padding:7px 8px;border:1px solid var(--line);border-radius:7px;background:#f5f6f7;color:var(--ink);font-size:11px;font-weight:700}.folder-rename:hover{border-color:var(--gold);background:#fbf8f0}.folder-filter{border-top:1px solid var(--line);padding-top:13px}.folder-filter label{display:block;margin-bottom:4px}.folder-filter select{margin:3px 0 0}
@media(max-width:390px){.folder-create{align-items:stretch;flex-direction:column}.folder-create button{width:100%}.folder-list{grid-template-columns:1fr}}.photo-controls{display:grid;grid-template-columns:1fr 78px;gap:7px;margin-top:9px}.photo-controls select,.photo-controls input{width:100%;min-width:0;padding:8px;border:1px solid var(--line);border-radius:8px;background:#fff;font-size:12px}.photo-controls .slide-select{grid-column:1/-1}.photo-label{font-size:10px;color:var(--muted);margin:7px 0 3px}
.slider-slots{display:grid;grid-template-columns:1fr;gap:10px;margin-top:14px}.slider-slot{display:grid;grid-template-columns:54px 1fr;gap:11px;align-items:center;padding:10px;border:1px solid var(--line);border-radius:11px;background:#fff}.slider-slot img{width:54px;height:68px;object-fit:cover;border-radius:6px;background:#eef1f5}.slider-slot strong{display:block;font-size:13px;color:var(--navy);margin-bottom:5px}.slider-slot select{width:100%;padding:10px;border:1px solid var(--line);border-radius:8px;background:#fff;font-size:13px}

.item p{font-size:13px;line-height:1.45;color:#526174}.item strong{color:var(--navy)}
.empty{padding:25px;text-align:center;color:var(--muted);background:#fafbfd;border-radius:11px}.notice{padding:11px 13px;border-radius:9px;background:#f3f5f8;color:#526174;font-size:13px;margin-top:10px}.notice.error{background:#fff0f0;color:var(--red)}.notice.success{background:#edf8f1;color:var(--green)}
.row{display:flex;align-items:center;justify-content:space-between;gap:10px}.row h2{margin:0}
@media(min-width:700px){main{padding-left:22px;padding-right:22px}.stats{grid-template-columns:repeat(4,1fr)}.grid{grid-template-columns:repeat(4,minmax(0,1fr))}.photo img{height:175px}}

.analytics-chart{display:flex;align-items:stretch;gap:10px;min-height:210px;padding:18px 4px 4px;overflow-x:auto;border-bottom:1px solid #e5e9ef}.chart-group{flex:1;min-width:38px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:7px}.chart-bars{height:166px;width:100%;display:flex;align-items:flex-end;justify-content:center;gap:4px;border-bottom:1px solid #dfe4ec}.chart-bar{width:min(38%,22px);min-width:8px;border-radius:5px 5px 0 0;min-height:2px}.chart-bar.income{background:#c9a45a}.chart-bar.expense{background:#64748b}.chart-label{font-size:11px;color:#718096;white-space:nowrap}.chart-value{font-size:10px;color:#64748b;white-space:nowrap}.chart-legend{display:flex;gap:18px;margin-top:10px;color:#64748b;font-size:13px}.chart-legend span{display:flex;align-items:center;gap:7px}.chart-legend i{display:inline-block;width:10px;height:10px;border-radius:3px}.legend-income{background:#c9a45a}.legend-expense{background:#64748b}
</style>
</head>
<body>
<header><div class="top"><div><div class="brand">IML DECORATING SERVICES</div><div class="sub">Private business dashboard</div></div><div class="secure">● PRIVATE ADMIN</div></div></header>
<main>
<nav class="tabs" aria-label="Dashboard sections">
<button class="active" data-tab="overview">Overview</button><button data-tab="gallery">Gallery</button><button data-tab="slider">Recent Work Slider</button><button data-tab="projects">Recent Projects</button><button data-tab="testimonials">Testimonials</button><button data-tab="enquiries">Enquiries</button><button data-tab="analytics">Business Analytics</button>
</nav>
<section class="panel active" id="overview">
<div class="card"><h2>Welcome back</h2><p class="muted">Manage your IML website content from one place. Changes you save here are stored with your existing photo library.</p>
<div class="stats"><div class="stat"><strong id="statPhotos">—</strong><span>Gallery photographs</span></div><div class="stat"><strong id="statProjects">—</strong><span>Recent projects</span></div><div class="stat"><strong id="statReviews">—</strong><span>Testimonials</span></div><div class="stat"><strong id="statEnquiries">0</strong><span>Enquiries saved</span></div></div></div>
<div class="card"><h3>Quick actions</h3><div class="actions"><button class="gold" onclick="go('gallery')">Upload photographs</button><button class="light" onclick="go('projects')">Manage projects</button><button class="light" onclick="go('testimonials')">Manage testimonials</button></div><div class="notice">Your public website gallery remains available. Only this dashboard and its management API require Access sign-in.</div></div>
</section>
<section class="panel" id="gallery">
<div class="card"><h2>Upload photographs</h2><p class="muted">Choose photos from your iPhone. JPG, PNG, WEBP, GIF and HEIC supported. Maximum 15MB per photo.</p><div class="upload"><input id="files" type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif" multiple><select id="uploadFolder" aria-label="Add uploaded photos to project folder"><option value="">Keep photos unassigned</option></select><button class="gold" onclick="uploadPhotos()">Upload to project</button></div><p class="muted">Choose a project folder before uploading to add the new photos to the end of that project automatically.</p><div id="uploadMessage"></div></div>
<div class="card folder-card"><div class="folder-heading"><div><h2>Project folders</h2><p class="muted">Keep each job’s photographs together. Assign photos to a folder and number them in the Gallery.</p></div><span class="folder-total" id="folderTotal">0 folders</span></div><div class="folder-create"><input id="folderName" placeholder="New folder name (e.g. Bathroom renovation)" aria-label="New project folder name"><button class="gold" onclick="addPhotoFolder()">Add folder</button></div><div id="folderList" class="folder-list"></div><div id="slideSummary" class="muted" style="margin-top:10px"></div></div>
<div class="card"><div class="row"><h2>Your photographs</h2><button class="light" onclick="loadPhotos()">Refresh</button></div><p class="muted" id="photoCount">Loading…</p><div class="grid" id="photoGrid"></div></div>
</section>
<section class="panel" id="slider">
<div class="card"><h2>Recent Work Slider</h2><p class="muted">Choose up to six photographs from your Gallery. Select the image for each position below — the order here is the order shown on your homepage.</p><div id="sliderSlots" class="slider-slots"></div><div class="actions"><button class="light" onclick="clearHomepageSlides()">Clear all positions</button><button class="gold" onclick="saveHomepageSlides()">Save slider order</button></div><div id="sliderMessage"></div></div>
</section>
<section class="panel" id="projects">
<div class="card"><h2>Recent Projects</h2><p class="muted">Create and manage project entries. Add a title, description and the image URL copied from the Gallery.</p><label>Project title</label><input id="projectTitle" placeholder="e.g. Full room decoration"><label>Description</label><textarea id="projectDescription" placeholder="Describe the work completed…"></textarea><label>Photo URL (optional)</label><input id="projectImage" placeholder="Paste a copied gallery image link"><div class="actions"><button class="gold" onclick="saveProject()">Save project</button><button class="light" onclick="clearProjectForm()">Clear</button></div><input type="hidden" id="projectId"></div>
<div class="card"><h3>Saved projects</h3><div id="projectList"></div></div>
</section>
<section class="panel" id="testimonials">
<div class="card"><h2>Customer testimonials</h2><p class="muted">Only publish genuine customer feedback, with the customer's permission.</p><label>Customer name or display name</label><input id="reviewName" placeholder="e.g. Sarah M."><label>Review</label><textarea id="reviewText" placeholder="Enter the customer's feedback…"></textarea><label>Rating</label><select id="reviewRating"><option value="5">5 stars</option><option value="4">4 stars</option><option value="3">3 stars</option><option value="2">2 stars</option><option value="1">1 star</option></select><div class="actions"><button class="gold" onclick="saveTestimonial()">Save testimonial</button><button class="light" onclick="clearReviewForm()">Clear</button></div><input type="hidden" id="reviewId"></div>
<div class="card"><h3>Saved testimonials</h3><div id="testimonialList"></div></div>
</section>
<section class="panel" id="enquiries">
<div class="card"><h2>Quote enquiries</h2><p class="muted">Website quote requests are saved here automatically. Newest enquiries appear first.</p><div id="enquiryList" class="empty">No enquiries yet.</div></div>
</section>

<section class="panel" id="analytics">
<div class="card"><div class="row"><h2>Business performance</h2><button class="light" onclick="loadData()">Refresh figures</button></div><p class="muted">Track money actually received, recorded expenses and estimated operating profit. Add historic entries using their original dates.</p>
<div class="actions"><button class="light" id="rangeWeek" onclick="setRange('week')">This week</button><button class="gold" id="rangeMonth" onclick="setRange('month')">This month</button><button class="light" id="rangeYear" onclick="setRange('year')">This year</button><button class="light" id="rangeAll" onclick="setRange('all')">All time</button></div>
<div class="stats" style="margin-top:14px">
<div class="stat"><strong id="anIncome">£0</strong><span>Money received</span></div>
<div class="stat"><strong id="anExpenses">£0</strong><span>Recorded expenses</span></div>
<div class="stat"><strong id="anProfit">£0</strong><span>Estimated profit</span></div>
<div class="stat"><strong id="anJobs">0</strong><span>Income entries</span></div>
</div><div class="notice" id="anPeriod">Showing this month</div>
</div>
<div class="card"><div class="row"><h3>Income &amp; expenses over time</h3><span class="muted" id="chartCaption">Monthly breakdown</span></div><div class="chart-legend"><span><i class="legend-income"></i>Income</span><span><i class="legend-expense"></i>Expenses</span></div><div id="analyticsChart" class="analytics-chart" role="img" aria-label="Bar chart comparing income and expenses"></div><p class="muted" id="chartNote">Based on the dates and amounts you have recorded.</p></div>
<div class="card"><h3>Add money received</h3><p class="muted">Record customer payments or completed job income. Use the actual payment date, including historic records.</p>
<label>Description / customer / job</label><input id="incomeDesc" placeholder="e.g. Smith – living room decoration">
<label>Amount received (£)</label><input id="incomeAmount" type="number" min="0.01" step="0.01" placeholder="e.g. 650">
<label>Date received</label><input id="incomeDate" type="date">
<div class="actions"><button class="gold" onclick="addFinanceEntry('income')">Save income</button></div><div id="incomeMessage"></div>
</div>
<div class="card"><h3>Add business expense</h3><p class="muted">Record materials, fuel, tools, insurance and other business costs.</p>
<label>Expense description</label><input id="expenseDesc" placeholder="e.g. Paint and materials">
<label>Amount (£)</label><input id="expenseAmount" type="number" min="0.01" step="0.01" placeholder="e.g. 125">
<label>Date paid</label><input id="expenseDate" type="date">
<div class="actions"><button class="gold" onclick="addFinanceEntry('expense')">Save expense</button></div><div id="expenseMessage"></div>
</div>
<div class="card"><h3>Income history</h3><div id="incomeList" class="empty">No income recorded yet.</div></div>
<div class="card"><h3>Expense history</h3><div id="expenseList" class="empty">No expenses recorded yet.</div></div>
</section>

<div id="globalMessage"></div>
</main>
<script>
const state={photos:[],projects:[],photoFolders:[],photoAssignments:{},activeFolderId:"",homepageSlides:Array(6).fill(""),testimonials:[],enquiries:[],income:[],expenses:[]};
let analyticsRange="month";
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function message(id,text,type="success"){const el=$(id);el.className="notice "+type;el.textContent=text;}
async function api(path,options={}){const response=await fetch(path,{...options,headers:{...(options.headers||{})}});if(response.status===401||response.status===403)throw new Error("Your admin session has expired. Refresh the page and sign in again.");if(!response.ok){let detail="Request failed";try{detail=(await response.json()).error||detail}catch{}throw new Error(detail)}return response.status===204?{}:response.json();}
function go(tab){document.querySelectorAll(".tabs button").forEach(b=>b.classList.toggle("active",b.dataset.tab===tab));document.querySelectorAll(".panel").forEach(p=>p.classList.toggle("active",p.id===tab));if(tab==="gallery"||tab==="slider")loadPhotos();if(tab==="slider")renderHomepageSlider();}
document.querySelectorAll(".tabs button").forEach(b=>b.addEventListener("click",()=>go(b.dataset.tab)));
async function loadPhotos(){try{const d=await api("/admin/api/photos");state.photos=d.photos||[];$("photoCount").textContent=state.photos.length+" photographs stored";$("statPhotos").textContent=state.photos.length;renderFolders();renderPhotos();renderHomepageSlider()}catch(e){message("globalMessage",e.message,"error")}}
function renderFolders(){const el=$("folderList");if(!el)return;el.innerHTML="";if(!state.photoFolders.some(f=>f.id===state.activeFolderId))state.activeFolderId="";if($("folderTotal"))$("folderTotal").textContent=state.photoFolders.length+" folder"+(state.photoFolders.length===1?"":"s");const uploadFolder=$("uploadFolder");if(uploadFolder){const chosen=uploadFolder.value;uploadFolder.innerHTML='<option value="">Keep photos unassigned</option>'+state.photoFolders.map(f=>'<option value="'+esc(f.id)+'">'+esc(f.name)+'</option>').join("");if(state.photoFolders.some(f=>f.id===chosen))uploadFolder.value=chosen;}if(!state.photoFolders.length){el.innerHTML='<div class="empty">No folders yet. Add one above to organise your photographs.</div>'}else state.photoFolders.forEach(folder=>{const count=Object.values(state.photoAssignments).filter(a=>a&&a.projectId===folder.id).length;const chip=document.createElement("div");chip.className="folder-chip"+(state.activeFolderId===folder.id?" active":"");const select=document.createElement("button");select.type="button";select.className="folder-select";const name=document.createElement("span");name.className="folder-name";name.textContent=folder.name;const total=document.createElement("span");total.className="folder-count";total.textContent=count+" photo"+(count===1?"":"s");select.append(name,total);select.onclick=()=>{state.activeFolderId=state.activeFolderId===folder.id?"":folder.id;renderFolders();renderPhotos()};const rename=document.createElement("button");rename.type="button";rename.className="folder-rename";rename.textContent="Rename";rename.setAttribute("aria-label","Rename "+folder.name);rename.onclick=()=>renamePhotoFolder(folder.id);chip.append(select,rename);el.append(chip)});}
async function renamePhotoFolder(folderId){const folder=state.photoFolders.find(f=>f.id===folderId);if(!folder)return;const proposed=prompt("Rename project folder:",folder.name);if(proposed===null)return;const name=proposed.trim();if(!name){alert("Folder name cannot be empty.");return}if(state.photoFolders.some(f=>f.id!==folderId&&f.name.toLowerCase()===name.toLowerCase())){alert("A folder with that name already exists.");return}const previous=folder.name;folder.name=name;try{await saveData();renderFolders();renderPhotos();renderHomepageSlider()}catch(error){folder.name=previous;renderFolders();alert("Could not save the folder name. Please try again.")}}
async function addPhotoFolder(){const input=$("folderName");const name=input.value.trim();if(!name){alert("Enter a project folder name.");return}if(state.photoFolders.some(f=>f.name.toLowerCase()===name.toLowerCase())){alert("A folder with that name already exists.");return}state.photoFolders.push({id:crypto.randomUUID(),name});input.value="";await saveData();renderFolders();renderPhotos()}
async function updatePhotoAssignment(key,projectId,number){state.photoAssignments[key]={projectId:projectId||"",number:number?Math.max(1,Math.min(999,Number(number))):""};await saveData();renderFolders()}
function renderHomepageSlider(){const el=$("sliderSlots");if(!el)return;el.innerHTML="";for(let i=0;i<6;i++){const row=document.createElement("div");row.className="slider-slot";const img=document.createElement("img");const currentKey=state.homepageSlides[i]||"";const currentPhoto=state.photos.find(p=>p.key===currentKey);const currentAssignment=state.photoAssignments[currentKey]||{};img.src=currentPhoto?currentPhoto.url:"";img.alt=currentPhoto?"Selected homepage photo":"Empty slide";const body=document.createElement("div");const title=document.createElement("strong");title.textContent="Slide "+(i+1);const folder=document.createElement("select");folder.setAttribute("aria-label","Choose project folder for slide "+(i+1));folder.innerHTML='<option value="">Choose a project folder…</option>'+state.photoFolders.map(f=>'<option value="'+esc(f.id)+'">'+esc(f.name)+'</option>').join("");folder.value=currentAssignment.projectId||"";const photo=document.createElement("select");photo.setAttribute("aria-label","Choose numbered photo for slide "+(i+1));photo.style.marginTop="5px";const fillPhotoOptions=()=>{const folderId=folder.value;const available=state.photos.filter(p=>{const a=state.photoAssignments[p.key]||{};return folderId&&a.projectId===folderId&&a.number!==""&&a.number!==undefined&&a.number!==null}).sort((a,b)=>Number(state.photoAssignments[a.key].number)-Number(state.photoAssignments[b.key].number));photo.innerHTML='<option value="">Choose a numbered photo…</option>'+available.map(p=>{const a=state.photoAssignments[p.key]||{};return '<option value="'+esc(p.key)+'">Photo '+esc(a.number)+'</option>'}).join("");if(currentKey&&available.some(p=>p.key===currentKey))photo.value=currentKey;else if(!currentKey)photo.value="";};fillPhotoOptions();folder.onchange=()=>{photo.value="";state.homepageSlides[i]="";img.src="";fillPhotoOptions()};photo.onchange=()=>{state.homepageSlides[i]=photo.value;const chosen=state.photos.find(p=>p.key===photo.value);img.src=chosen?chosen.url:""};body.append(title,folder,photo);row.append(img,body);el.append(row)}}
async function saveHomepageSlides(){const chosen=state.homepageSlides.filter(Boolean);if(new Set(chosen).size!==chosen.length){message("sliderMessage","Please choose a different photo for each slide.","error");return}await saveData();message("sliderMessage","Recent Work slider order saved.");renderHomepageSlider()}
function clearHomepageSlides(){if(!confirm("Clear all six homepage slider positions?"))return;state.homepageSlides=Array(6).fill("");renderHomepageSlider()}
function renderPhotos(){const grid=$("photoGrid");grid.innerHTML="";const filter=state.activeFolderId;const visiblePhotos=state.photos.filter(p=>{const a=state.photoAssignments[p.key]||{};return !filter||a.projectId===filter});if(!visiblePhotos.length){grid.innerHTML='<div class="empty">No photographs in this folder yet.</div>';return}for(const p of visiblePhotos){const card=document.createElement("div");card.className="photo";const img=document.createElement("img");img.src=p.url;img.alt="IML project photograph";const info=document.createElement("div");info.className="info";const name=document.createElement("div");name.className="filename";name.textContent=p.key;const assignment=state.photoAssignments[p.key]||{};const controls=document.createElement("div");controls.className="photo-controls";const folder=document.createElement("select");folder.setAttribute("aria-label","Project folder");folder.innerHTML='<option value="">Unassigned folder</option>'+state.photoFolders.map(f=>'<option value="'+esc(f.id)+'">'+esc(f.name)+'</option>').join("");folder.value=assignment.projectId||"";const number=document.createElement("input");number.type="number";number.min="1";number.max="999";number.placeholder="Photo #";number.value=assignment.number||"";number.setAttribute("aria-label","Photo number in project");folder.onchange=()=>updatePhotoAssignment(p.key,folder.value,number.value);number.onchange=()=>updatePhotoAssignment(p.key,folder.value,number.value);const label=document.createElement("div");label.className="photo-label";label.textContent="Project folder and photo number";controls.append(folder,number);info.append(name,label,controls);const actions=document.createElement("div");actions.className="actions";const copy=document.createElement("button");copy.className="light";copy.textContent="Copy link";copy.onclick=async()=>{try{await navigator.clipboard.writeText(location.origin+p.url);copy.textContent="Copied"}catch{prompt("Copy image link",location.origin+p.url)}};const del=document.createElement("button");del.className="danger";del.textContent="Delete";del.onclick=()=>deletePhoto(p.key);actions.append(copy,del);info.append(actions);card.append(img,info);grid.append(card)}}
async function uploadPhotos(){const files=$("files").files;if(!files.length){message("uploadMessage","Choose at least one photograph.","error");return}const folderId=$("uploadFolder")?.value||"";const form=new FormData();for(const f of files)form.append("photos",f);message("uploadMessage","Uploading photographs…");try{const d=await api("/admin/api/upload",{method:"POST",body:form});if(folderId&&d.uploaded&&d.uploaded.length){const existing=Object.values(state.photoAssignments).filter(a=>a&&a.projectId===folderId).map(a=>Number(a.number)||0);let nextNumber=Math.max(0,...existing)+1;d.uploaded.forEach(key=>{state.photoAssignments[key]={projectId:folderId,number:nextNumber++}});await saveData()}$("files").value="";message("uploadMessage",String(d.uploaded.length)+" photograph(s) uploaded"+(folderId?" and added to the selected project":"")+(d.rejected&&d.rejected.length?"; "+d.rejected.length+" skipped":"")+".");await loadPhotos()}catch(e){message("uploadMessage",e.message,"error")}}
async function deletePhoto(key){if(!confirm("Permanently delete this photograph?"))return;try{await api("/admin/api/delete",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({key})});await loadPhotos()}catch(e){message("globalMessage",e.message,"error")}}

function money(value){return new Intl.NumberFormat("en-GB",{style:"currency",currency:"GBP"}).format(Number(value)||0)}
function localDateInput(){const d=new Date();return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10)}
function setRange(range){analyticsRange=range;["Week","Month","Year","All"].forEach(x=>{const b=$("range"+x);if(b)b.className=(x.toLowerCase()===range?"gold":"light")});renderAnalytics()}
function inRange(dateValue){if(!dateValue)return false;const d=new Date(dateValue+"T12:00:00");if(Number.isNaN(d.getTime()))return false;const now=new Date();if(analyticsRange==="all")return true;if(analyticsRange==="year")return d.getFullYear()===now.getFullYear();if(analyticsRange==="month")return d.getFullYear()===now.getFullYear()&&d.getMonth()===now.getMonth();const start=new Date(now);start.setHours(0,0,0,0);start.setDate(start.getDate()-((start.getDay()+6)%7));const end=new Date(start);end.setDate(end.getDate()+7);return d>=start&&d<end}
async function addFinanceEntry(kind){const income=kind==="income";const desc=$(income?"incomeDesc":"expenseDesc").value.trim();const amount=Number($(income?"incomeAmount":"expenseAmount").value);const date=$(income?"incomeDate":"expenseDate").value;if(!desc||!Number.isFinite(amount)||amount<=0||!date){message(income?"incomeMessage":"expenseMessage","Enter a description, valid amount and date.","error");return}const item={id:crypto.randomUUID(),description:desc,amount:Math.round(amount*100)/100,date,createdAt:new Date().toISOString()};if(income)state.income.unshift(item);else state.expenses.unshift(item);try{await saveData();$(income?"incomeDesc":"expenseDesc").value="";$(income?"incomeAmount":"expenseAmount").value="";message(income?"incomeMessage":"expenseMessage",income?"Income saved.":"Expense saved.");}catch(e){if(income)state.income.shift();else state.expenses.shift();message(income?"incomeMessage":"expenseMessage",e.message,"error")}}
function renderFinanceList(id,items,kind){const el=$(id);el.innerHTML="";if(!items.length){el.className="empty";el.textContent="No entries recorded yet.";return}el.className="";items.slice(0,100).forEach(item=>{const row=document.createElement("article");row.className="item";const title=document.createElement("strong");title.textContent=item.description||kind;const meta=document.createElement("p");meta.textContent=(item.date||"Date not set")+" · "+money(item.amount);const del=document.createElement("button");del.className="danger";del.textContent="Delete";del.onclick=async()=>{if(!confirm("Delete this financial entry?"))return;const list=kind==="Income"?state.income:state.expenses;const old=list.slice();if(kind==="Income")state.income=list.filter(x=>x.id!==item.id);else state.expenses=list.filter(x=>x.id!==item.id);try{await saveData()}catch(e){if(kind==="Income")state.income=old;else state.expenses=old;message("globalMessage",e.message,"error")}};row.append(title,meta,del);el.append(row)})}
function chartBuckets(){
 const now=new Date(), buckets=[];
 const add=(key,label,start,end)=>buckets.push({key,label,start,end,income:0,expense:0});
 const dayStart=d=>new Date(d.getFullYear(),d.getMonth(),d.getDate());
 if(analyticsRange==="week"){
  const monday=dayStart(now);monday.setDate(monday.getDate()-((monday.getDay()+6)%7));
  for(let i=0;i<7;i++){const a=new Date(monday);a.setDate(a.getDate()+i);const b=new Date(a);b.setDate(b.getDate()+1);add(a.toISOString().slice(0,10),a.toLocaleDateString("en-GB",{weekday:"short"}),a,b)}
 }else if(analyticsRange==="month"){
  const first=new Date(now.getFullYear(),now.getMonth(),1);const count=new Date(now.getFullYear(),now.getMonth()+1,0).getDate();
  for(let i=0;i<count;i+=7){const a=new Date(first);a.setDate(i+1);const b=new Date(first);b.setDate(Math.min(i+8,count+1));add(String(i),"W"+(Math.floor(i/7)+1),a,b)}
 }else if(analyticsRange==="year"){
  for(let i=0;i<12;i++){const a=new Date(now.getFullYear(),i,1),b=new Date(now.getFullYear(),i+1,1);add(String(i),a.toLocaleDateString("en-GB",{month:"short"}),a,b)}
 }else{
  const years=[...new Set([...state.income,...state.expenses].map(x=>Number(String(x.date||"").slice(0,4))).filter(y=>y>=2000))].sort((a,b)=>a-b);
  if(!years.length)years.push(now.getFullYear());
  years.forEach(y=>add(String(y),String(y),new Date(y,0,1),new Date(y+1,0,1)));
 }
 const assign=(items,key)=>items.forEach(x=>{if(!x.date)return;const d=new Date(x.date+"T12:00:00");const bucket=buckets.find(b=>d>=b.start&&d<b.end);if(bucket)bucket[key]+=Number(x.amount)||0});
 assign(state.income,"income");assign(state.expenses,"expense");return buckets;
}
function renderChart(){const el=$("analyticsChart");if(!el)return;const buckets=chartBuckets();const max=Math.max(1,...buckets.flatMap(b=>[b.income,b.expense]));el.innerHTML=buckets.map(b=>{const ih=Math.max(b.income?3:0,b.income/max*150),eh=Math.max(b.expense?3:0,b.expense/max*150);return '<div class="chart-group"><div class="chart-value">'+(b.income||b.expense?money(b.income+b.expense):"")+'</div><div class="chart-bars"><div class="chart-bar income" style="height:'+ih+'px" title="Income: '+money(b.income)+'"></div><div class="chart-bar expense" style="height:'+eh+'px" title="Expenses: '+money(b.expense)+'"></div></div><div class="chart-label">'+esc(b.label)+'</div></div>'}).join("");$("chartCaption").textContent=({week:"Daily breakdown",month:"Weekly breakdown",year:"Monthly breakdown",all:"Yearly breakdown"}[analyticsRange]);$("chartNote").textContent=buckets.length?"Each pair compares recorded income and expenses. Hover or tap a bar to see its amount.":"Add income or expense entries to populate the chart."}
function renderAnalytics(){if(!$("anIncome"))return;const inc=state.income.filter(x=>inRange(x.date));const exp=state.expenses.filter(x=>inRange(x.date));const totalIncome=inc.reduce((a,x)=>a+(Number(x.amount)||0),0);const totalExpense=exp.reduce((a,x)=>a+(Number(x.amount)||0),0);$("anIncome").textContent=money(totalIncome);$("anExpenses").textContent=money(totalExpense);$("anProfit").textContent=money(totalIncome-totalExpense);$("anJobs").textContent=inc.length;$("anPeriod").textContent="Showing "+({week:"this week",month:"this month",year:"this year",all:"all recorded time"}[analyticsRange])+" · "+inc.length+" income entries · "+exp.length+" expenses";renderChart();renderFinanceList("incomeList",state.income,"Income");renderFinanceList("expenseList",state.expenses,"Expense")}

if($("incomeDate"))$("incomeDate").value=localDateInput();if($("expenseDate"))$("expenseDate").value=localDateInput();
async function loadData(){try{const d=await api("/admin/api/data");state.projects=d.projects||[];state.photoFolders=d.photoFolders||[];state.photoAssignments=d.photoAssignments||{};state.homepageSlides=Array.from({length:6},(_,i)=>(d.homepageSlides||[])[i]||"");state.testimonials=d.testimonials||[];state.enquiries=d.enquiries||[];state.income=d.income||[];state.expenses=d.expenses||[];renderData();renderFolders();renderPhotos();renderHomepageSlider()}catch(e){message("globalMessage",e.message,"error")}}
async function saveData(){try{await api("/admin/api/data",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({projects:state.projects,photoFolders:state.photoFolders,photoAssignments:state.photoAssignments,homepageSlides:state.homepageSlides,testimonials:state.testimonials,enquiries:state.enquiries,income:state.income,expenses:state.expenses})});renderData();message("globalMessage","Changes saved successfully.")}catch(e){message("globalMessage",e.message,"error")}}
function renderData(){$("statProjects").textContent=state.projects.length;$("statReviews").textContent=state.testimonials.length;$("statEnquiries").textContent=state.enquiries.length;renderItems("projectList",state.projects,"project");renderItems("testimonialList",state.testimonials,"testimonial");renderEnquiries();renderAnalytics()}
function renderEnquiries(){const el=$("enquiryList");el.innerHTML="";if(!state.enquiries.length){el.className="empty";el.textContent="No enquiries yet.";return}el.className="";state.enquiries.forEach(item=>{const card=document.createElement("article");card.className="item";const title=document.createElement("strong");title.textContent=item.name||"Website enquiry";const meta=document.createElement("p");meta.textContent=[item.email,item.phone,item.type,item.location].filter(Boolean).join(" · ");const details=document.createElement("p");details.textContent=item.details||item.message||"";const date=document.createElement("p");date.className="muted";date.textContent=item.receivedAt?new Date(item.receivedAt).toLocaleString():"Date not available";const actions=document.createElement("div");actions.className="actions";const reply=document.createElement("a");reply.href="mailto:"+encodeURIComponent(item.email||"");reply.textContent="Reply by email";reply.className="button-link";reply.style.cssText="display:inline-block;padding:10px 13px;border-radius:9px;background:#eef1f5;color:#344256;text-decoration:none;font-weight:650";actions.append(reply);card.append(title,meta,details,date,actions);el.append(card)})}
function renderItems(target,items,type){const el=$(target);el.innerHTML="";if(!items.length){el.innerHTML='<div class="empty">Nothing added yet.</div>';return}items.forEach(item=>{const card=document.createElement("div");card.className="item";const title=document.createElement("strong");title.textContent=type==="project"?item.title:item.name;const body=document.createElement("p");body.textContent=type==="project"?item.description:item.text;card.append(title,body);if(type==="testimonial"){const rating=document.createElement("p");rating.textContent="★".repeat(Number(item.rating)||5);card.append(rating)}const actions=document.createElement("div");actions.className="actions";if(type==="testimonial"){const publish=document.createElement("button");publish.className=item.approved?"gold":"light";publish.textContent=item.approved?"Published":"Approve & publish";publish.onclick=()=>{item.approved=!item.approved;saveData()};actions.append(publish)}const edit=document.createElement("button");edit.className="light";edit.textContent="Edit";edit.onclick=()=>type==="project"?editProject(item.id):editTestimonial(item.id);const remove=document.createElement("button");remove.className="danger";remove.textContent="Delete";remove.onclick=()=>removeItem(type,item.id);actions.append(edit,remove);card.append(actions);el.append(card)})}
function saveProject(){const title=$("projectTitle").value.trim();if(!title){alert("Enter a project title.");return}const id=$("projectId").value||crypto.randomUUID();const item={id,title,description:$("projectDescription").value.trim(),image:$("projectImage").value.trim()};const i=state.projects.findIndex(x=>x.id===id);if(i>=0)state.projects[i]=item;else state.projects.unshift(item);clearProjectForm();saveData()}
function editProject(id){const p=state.projects.find(x=>x.id===id);if(!p)return;$("projectId").value=p.id;$("projectTitle").value=p.title;$("projectDescription").value=p.description||"";$("projectImage").value=p.image||"";go("projects");window.scrollTo({top:0,behavior:"smooth"})}
function clearProjectForm(){$("projectId").value="";$("projectTitle").value="";$("projectDescription").value="";$("projectImage").value=""}
function saveTestimonial(){const name=$("reviewName").value.trim(),text=$("reviewText").value.trim();if(!name||!text){alert("Enter a customer name and review.");return}const id=$("reviewId").value||crypto.randomUUID();const item={id,name,text,rating:Number($("reviewRating").value),approved:false};const i=state.testimonials.findIndex(x=>x.id===id);if(i>=0){item.approved=state.testimonials[i].approved;state.testimonials[i]=item}else state.testimonials.unshift(item);clearReviewForm();saveData()}
function editTestimonial(id){const r=state.testimonials.find(x=>x.id===id);if(!r)return;$("reviewId").value=r.id;$("reviewName").value=r.name;$("reviewText").value=r.text;$("reviewRating").value=String(r.rating||5);go("testimonials");window.scrollTo({top:0,behavior:"smooth"})}
function clearReviewForm(){$("reviewId").value="";$("reviewName").value="";$("reviewText").value="";$("reviewRating").value="5"}
async function removeItem(type,id){if(!confirm("Delete this entry?"))return;if(type==="project")state.projects=state.projects.filter(x=>x.id!==id);else state.testimonials=state.testimonials.filter(x=>x.id!==id);await saveData()}
loadData();loadPhotos();
</script>
</body>
</html>`;
