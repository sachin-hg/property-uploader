
const apiKey = process.env.API_KEY

import fs from "fs";
import path from "path";
import util from "util";
import { exec } from "child_process";
import OpenAI from "openai";
import { time } from "console";

const INPUT_VIDEO = "input.mp4";
const FRAMES_DIR = "frames";
const SCENES_FILE = "scenes.log";

const execPromise = util.promisify(exec);
const client = new OpenAI({ apiKey });



const SIMILARITY_THRESHOLD = 0.85; // tweak for stricter or looser grouping



// Compute embedding for an image using OpenAI
async function getEmbedding(imgPath) {
  const buffer = fs.readFileSync(imgPath);
  const base64 = buffer.toString("base64");


  const response = await client.embeddings.create({
    model: "clip-image-embedding-1",
    input: `data:image/jpeg;base64,${base64}` // buffer directly
  });
  
  const embedding = response.data[0].embedding;
}

// Cosine similarity between two vectors
function cosineSim(a, b) {
  const dot = a.reduce((sum, v, i) => sum + v * b[i], 0);
  const normA = Math.sqrt(a.reduce((sum, v) => sum + v * v, 0));
  const normB = Math.sqrt(b.reduce((sum, v) => sum + v * v, 0));
  return dot / (normA * normB);
}

// Cluster similar frames
async function clusterFrames() {
  const files = fs.readdirSync(FRAMES_DIR).filter(f => f.endsWith(".jpg"));
  const embeddings = {};

  console.log("🔹 Computing embeddings...");
  for (const file of files) {
    embeddings[file] = await getEmbedding(path.join(FRAMES_DIR, file));
  }

  console.log("🔹 Clustering frames...");
  const clusters = [];
  const visited = new Set();

  for (let i = 0; i < files.length; i++) {
    const fileA = files[i];
    if (visited.has(fileA)) continue;

    const cluster = [fileA];
    visited.add(fileA);

    for (let j = i + 1; j < files.length; j++) {
      const fileB = files[j];
      if (visited.has(fileB)) continue;

      const sim = cosineSim(embeddings[fileA], embeddings[fileB]);
      if (sim >= SIMILARITY_THRESHOLD) {
        cluster.push(fileB);
        visited.add(fileB);
      }
    }

    clusters.push(cluster);
  }

  return clusters;
}



// Step 1: Extract scene frames + timestamps
async function extractScenes(inputFile, outputDir) {
  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir);

  const cmd = `
    ffmpeg -i "${inputFile}" \
    -vf "fps=1/1,scale=640:-1,showinfo" \
    -fps_mode vfr \
    -q:v 2 \
    -pix_fmt yuvj420p \
    "${outputDir}/scene-%03d.jpg" \
    -hide_banner -loglevel info 2> ${SCENES_FILE}
  `;

  console.log("Running:", cmd);
  try {
    await execPromise(cmd);
    console.log("✅ Scenes extracted + log saved to", SCENES_FILE);
  } catch (err) {
    console.error("❌ FFmpeg failed:", err.stderr || err.message);
  }
}

// Step 2: Parse timestamps from FFmpeg logs
function parseTimestamps() {
  if (!fs.existsSync(SCENES_FILE)) return [];

  const log = fs.readFileSync(SCENES_FILE, "utf8");
  const regex = /pts_time:(\d+\.\d+)/g;

  const times = [];
  let match;
  while ((match = regex.exec(log)) !== null) {
    times.push(parseFloat(match[1]));
  }

  const timeline = [];
  for (let i = 0; i < times.length; i++) {
    timeline.push({
      scene: i + 1,
      start: i === 0 ? 0 : times[i - 1],
      end: times[i],
    });
  }

  return timeline;
}

function parseGptJson(content) {
    // Remove markdown code block if present
    const cleaned = content
      .trim()
      .replace(/^```json\s*/i, "")
      .replace(/```$/, "")
      .trim();
  
    try {
      return JSON.parse(cleaned);
    } catch (err) {
      console.warn("⚠️ Failed to parse GPT JSON:", err);
      return null;
    }
  }
  

// Step 3: Classify each frame using GPT
async function classifyFrames() {
  const files = fs.readdirSync(FRAMES_DIR).filter(f => f.endsWith(".jpg"));

  const results = await Promise.all(
    files.map(async (file) => {
      const filePath = path.join(FRAMES_DIR, file);
      const imgBuffer = fs.readFileSync(filePath);

      const response = await client.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Identify the room type (living room, bedroom, bathroom, kitchen, balcony, exterior, hallway, other). detect amenities present such as: refrigerator, TV, TV unit, wardrobe, AC, fans, chimney, hob, bed, sofa, table, curtains, geyser, mirrors, modular kitchen fittings, carpet, study table, washing machine, etc. Respond with a parsable json object with the room type & an array of amenities if visible in the image",
              },
              {
                type: "image_url",
                image_url: { url: `data:image/jpeg;base64,${imgBuffer.toString("base64")}` },
              },
            ],
          },
        ],
      });
      
      // Convert GPT response into a real JSON object
      const gptText = response.choices?.[0]?.message?.content || "";
      const roomInfo = parseGptJson(gptText);
      
      console.log("✅ Parsed GPT JSON:", roomInfo);
      
      return { file, roomType: roomInfo };
    })
  );

  return results;
}

// Step 4: Merge timestamps + classifications
function buildTimeline(results, timestamps) {
  return results.map((r, i) => ({
    scene: i + 1,
    room: r.roomType,
    start: timestamps[i]?.start ?? null,
    end: timestamps[i]?.end ?? null,
    frame: r.file,
  }));
}

/*
 "scene": 94,
    "room": {
      "room_type": "kitchen",
      "amenities": [
        "modular kitchen fittings",
        "sink"
      ]
    },
    "start": null,
    "end": null,
    "frame": "scene-094.jpg"
*/

function groupFrames(frames) {
    let groups = [];
    let current = { type: (frames[0].room.room_type || frames[0].room.roomType || '').toLowerCase(), frames: [frames[0]] };
    let groupIndex = {};
  
    for (let i = 2; i <= frames.length; i++) {
      const frameType = (frames[i - 1].room.room_type || frames[i - 1].room.roomType || '').toLowerCase();
      if (frameType === current.type) {
        current.frames.push(frames[i]);
      } else {
        groups.push(current);
        current = { type: frameType, frames: [frames[i]] };
      }
    }
    groups.push(current); // push last one
  
    // Label groups
    let results = [];
    groups.forEach(g => {
      if (!groupIndex[g.type]) groupIndex[g.type] = 1;
      const idx = groupIndex[g.type]++;
      const isValid = g.frames.length >= 4;
  
      results.push({
        frames: g.frames,
        room_id: (isValid ? g.type : `invalid_${g.type}`) + idx
      });
    });
  
    return results;
  }
  
  function processRooms(rooms) {
    const output = [];
    let kitchenSeen = false;
    let livingCount = 0;
  
    for (let i = 0; i < rooms.length; i++) {
      const current = rooms[i];
      const prev = output[output.length - 1];
      const next = rooms[i + 1];
  
      let type = current.room_id.replace(/[0-9]/g, "").trim(); // "bedroom", "bathroom", etc.
  
      // 🛏️ Bedroom → Bathroom → Bedroom
      if (
        prev &&
        next &&
        prev.room_id.startsWith("bedroom") &&
        type === "bathroom" &&
        next.room_id.startsWith("bedroom")
      ) {
        prev.frames.push(...current.frames, ...next.frames);
        i++; // skip next
        continue;
      }
  
      // 🛏️ Bedroom → Balcony → Bedroom
      if (
        prev &&
        next &&
        prev.room_id.startsWith("bedroom") &&
        type === "other" &&
        next.room_id.startsWith("bedroom")
      ) {
        prev.frames.push(...current.frames, ...next.frames);
        i++;
        continue;
      }
  
      // 🛋️ Living room → Balcony → Living room
      if (
        prev &&
        next &&
        prev.room_id.startsWith("living room") &&
        type === "other" &&
        next.room_id.startsWith("living room")
      ) {
        prev.frames.push(...current.frames, ...next.frames);
        i++;
        continue;
      }
  
      // 🛋️ Living room → Kitchen → Living room
      if (
        prev &&
        next &&
        prev.room_id.startsWith("living room") &&
        type.startsWith("kitchen") &&
        next.room_id.startsWith("living room")
      ) {
        prev.frames.push(...current.frames, ...next.frames);
        i++;
        continue;
      }
  
      // 🍳 Kitchens → assume only one
      if (type.startsWith("kitchen")) {
        if (kitchenSeen) {
          current.room_id = "kitchen_main";
        } else {
          current.room_id = "kitchen_main";
          kitchenSeen = true;
        }
      }
  
      // 🛋️ Living rooms → assign 1 or 2
      if (type.startsWith("living room")) {
        livingCount++;
        current.room_id = `living room${livingCount}`;
      }
  
      output.push(current);
    }
  
    return output;
  }
  
async function main() {
//   await extractScenes(INPUT_VIDEO, FRAMES_DIR);

  const timestamps = parseTimestamps();
  const results = await classifyFrames();

  // Run clustering

    // const clusters = await clusterFrames();
    // console.log("✅ Frame clusters:");
    // clusters.forEach((c, i) => {
    //   console.log(`Cluster ${i + 1}:`, c);
    // });
  
    // fs.writeFileSync("frame_clusters.json", JSON.stringify(clusters, null, 2));
    // console.log("✅ Saved frame_clusters.json");
  

  const timeline = buildTimeline(results, timestamps);
  const groupedFrames = groupFrames(timeline).filter(x => !x.room_id.startsWith('invalid'))
  const processedFrames = processRooms(groupedFrames)
  console.log("📊 Room Segmentation:");
  console.table(timeline);

  fs.writeFileSync("timeline.json", JSON.stringify({timeline, groupedFrames, processedFrames}, null, 2));
  console.log("✅ Saved timeline.json");
}

main().catch(console.error);


