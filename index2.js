const apiKey = process.env.OPENAI_API_KEY

import fs from 'fs'
import path from 'path'
import util from 'util'
import { exec } from 'child_process'
import OpenAI from 'openai'
import { time } from 'console'

const INPUT_VIDEO = 'input.mp4'
const FRAMES_DIR = 'frames'
const SCENES_FILE = 'scenes.log'

const execPromise = util.promisify(exec)
const client = new OpenAI({ apiKey })

const SIMILARITY_THRESHOLD = 0.85 // tweak for stricter or looser grouping

// Compute embedding for an image using OpenAI
async function getEmbedding (imgPath) {
  const buffer = fs.readFileSync(imgPath)
  const base64 = buffer.toString('base64')

  const response = await client.embeddings.create({
    model: 'clip-image-embedding-1',
    input: `data:image/jpeg;base64,${base64}` // buffer directly
  })

  const embedding = response.data[0].embedding
}

// Cosine similarity between two vectors
function cosineSim (a, b) {
  const dot = a.reduce((sum, v, i) => sum + v * b[i], 0)
  const normA = Math.sqrt(a.reduce((sum, v) => sum + v * v, 0))
  const normB = Math.sqrt(b.reduce((sum, v) => sum + v * v, 0))
  return dot / (normA * normB)
}

// Cluster similar frames
async function clusterFrames () {
  const files = fs.readdirSync(FRAMES_DIR).filter(f => f.endsWith('.jpg'))
  const embeddings = {}

  console.log('🔹 Computing embeddings...')
  for (const file of files) {
    embeddings[file] = await getEmbedding(path.join(FRAMES_DIR, file))
  }

  console.log('🔹 Clustering frames...')
  const clusters = []
  const visited = new Set()

  for (let i = 0; i < files.length; i++) {
    const fileA = files[i]
    if (visited.has(fileA)) continue

    const cluster = [fileA]
    visited.add(fileA)

    for (let j = i + 1; j < files.length; j++) {
      const fileB = files[j]
      if (visited.has(fileB)) continue

      const sim = cosineSim(embeddings[fileA], embeddings[fileB])
      if (sim >= SIMILARITY_THRESHOLD) {
        cluster.push(fileB)
        visited.add(fileB)
      }
    }

    clusters.push(cluster)
  }

  return clusters
}

// Step 1: Extract scene frames + timestamps
async function extractScenes (inputFile, outputDir) {
  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir)

  const cmd = `
    ffmpeg -i "${inputFile}" \
    -vf "fps=1/1,scale=640:-1,showinfo" \
    -fps_mode vfr \
    -q:v 2 \
    -pix_fmt yuvj420p \
    "${outputDir}/scene-%03d.jpg" \
    -hide_banner -loglevel info 2> ${SCENES_FILE}
  `

  console.log('Running:', cmd)
  try {
    await execPromise(cmd)
    console.log('✅ Scenes extracted + log saved to', SCENES_FILE)
  } catch (err) {
    console.error('❌ FFmpeg failed:', err.stderr || err.message)
  }
}

// Step 2: Parse timestamps from FFmpeg logs
function parseTimestamps () {
  if (!fs.existsSync(SCENES_FILE)) return []

  const log = fs.readFileSync(SCENES_FILE, 'utf8')
  const regex = /pts_time:(\d+\.\d+)/g

  const times = []
  let match
  while ((match = regex.exec(log)) !== null) {
    times.push(parseFloat(match[1]))
  }

  const timeline = []
  for (let i = 0; i < times.length; i++) {
    timeline.push({
      scene: i + 1,
      start: i === 0 ? 0 : times[i - 1],
      end: times[i]
    })
  }

  return timeline
}

function parseGptJson (content) {
  // Remove markdown code block if present
  const cleaned = content
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/```$/, '')
    .trim()

  try {
    return JSON.parse(cleaned)
  } catch (err) {
    console.warn('⚠️ Failed to parse GPT JSON:', err)
    return null
  }
}

// Step 3: Classify each frame using GPT
async function classifyFrames () {
  const files = fs.readdirSync(FRAMES_DIR).filter(f => f.endsWith('.jpg'))

  console.log('\n🏷️ Classifying frames using AI...')
  console.log(`   Total frames to classify: ${files.length}`)

  let processedCount = 0
  const results = await Promise.all(
    files.map(async file => {
      const filePath = path.join(FRAMES_DIR, file)
      const imgBuffer = fs.readFileSync(filePath)

      const response = await client.chat.completions.create({
        model: 'gpt-4o-mini',
        messages: [
          {
            role: 'system',
            content:
              'You are an expert real estate analyst specializing in property assessment and room identification. Analyze images with high attention to detail.'
          },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `Identify the room type (living room, bedroom, bathroom, kitchen, balcony, exterior, hallway, other). detect amenities present such as: refrigerator, TV, TV unit, wardrobe, AC, fans, chimney, hob, bed, sofa, table, curtains, geyser, mirrors, modular kitchen fittings, carpet, study table, washing machine, etc. Respond with a parsable json object with the room type & an array of amenities if visible in the image
                RESPONSE FORMAT:
Provide a JSON object with:
{
  "room_type": "exact room type from the list above",
  "amenities": ["list", "all", "visible", "amenities", "be", "specific"],
  "confidence": "high/medium/low based on image clarity",
  "additional_notes": "any relevant observations about room condition or special features"
}
                `,
                text2: `Analyze this property image and provide a detailed assessment.

ROOM TYPE CLASSIFICATION:
Identify the room type from the following categories:
- bedroom: sleeping area with bed
- living room: common area with seating arrangements
- kitchen: cooking area with counters/appliances
- bathroom: toilet/shower/bathing area
- balcony: outdoor attached space
- dining room: dedicated eating area with dining table
- study room: workspace with desk/chair
- hallway: corridor/passage connecting rooms
- exterior: outside view of building
- other: spaces that don't fit above categories

AMENITIES & FEATURES DETECTION:
Carefully identify ALL visible amenities and features from these categories:

Furniture:
- bed (single/double/queen/king if identifiable)
- sofa/couch
- dining table
- coffee table
- study table/desk
- chairs
- wardrobe/almirah
- dressing table
- TV unit/entertainment center
- bookshelf
- cabinets/storage units

Appliances & Electronics:
- TV/television
- AC/air conditioner
- ceiling fan
- exhaust fan
- refrigerator/fridge
- washing machine
- microwave
- water purifier/RO
- geyser/water heater

Kitchen Specific:
- modular kitchen/kitchen cabinets
- chimney
- hob/gas stove/cooktop
- oven
- dishwasher
- kitchen sink
- kitchen counter/countertop

Bathroom Specific:
- toilet/WC
- washbasin/sink
- shower area
- bathtub
- mirror
- bathroom fittings
- tiles

Fixtures & Fittings:
- curtains/blinds
- lights/lamps/chandelier
- switches/electrical points
- windows
- doors
- flooring type (tiles/wooden/marble if visible)
- false ceiling
- wallpaper/textured walls

Additional Features:
- carpet/rug
- paintings/wall art
- plants/indoor garden
- balcony grill/railing

RESPONSE FORMAT:
Provide a JSON object with:
{
  "room_type": "exact room type from the list above",
  "amenities": ["list", "all", "visible", "amenities", "be", "specific"],
  "confidence": "high/medium/low based on image clarity",
  "additional_notes": "any relevant observations about room condition or special features"
}

Be precise and list ONLY what is clearly visible. If unsure about an item, don't include it.`
              },
              {
                type: 'image_url',
                image_url: {
                  url: `data:image/jpeg;base64,${imgBuffer.toString('base64')}`
                }
              }
            ]
          }
        ],
        max_tokens: 500,
        temperature: 0.2 // Lower temperature for more consistent classification
      })

      // Convert GPT response into a real JSON object
      const gptText = response.choices?.[0]?.message?.content || ''
      const roomInfo = parseGptJson(gptText)

      processedCount++
      if (processedCount % 10 === 0) {
        console.log(
          `   Progress: ${processedCount}/${files.length} frames classified...`
        )
      }

      return { file, roomType: roomInfo }
    })
  )

  console.log(`   ✅ Classification complete: ${files.length} frames processed`)

  return results
}

// Step 4: Merge timestamps + classifications
function buildTimeline (results, timestamps) {
  return results.map((r, i) => ({
    scene: i + 1,
    room: r.roomType,
    start: timestamps[i]?.start ?? null,
    end: timestamps[i]?.end ?? null,
    frame: r.file
  }))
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

function groupFrames (frames) {
  let groups = []
  let current = {
    type: (
      frames[0].room?.room_type ||
      frames[0].room?.roomType ||
      ''
    ).toLowerCase(),
    frames: [frames[0]]
  }
  let groupIndex = {}

  for (let i = 2; i <= frames.length; i++) {
    const frameType = (
      frames[i - 1]?.room?.room_type ||
      frames[i - 1]?.room?.roomType ||
      ''
    ).toLowerCase()
    if (frameType === current.type) {
      current.frames.push(frames[i])
    } else {
      groups.push(current)
      current = { type: frameType, frames: [frames[i]] }
    }
  }
  groups.push(current) // push last one

  // Label groups
  let results = []
  groups.forEach(g => {
    if (!groupIndex[g.type]) groupIndex[g.type] = 1
    const idx = groupIndex[g.type]++
    const isValid = g.frames.length >= 4

    results.push({
      frames: g.frames,
      room_id: (isValid ? g.type : `invalid_${g.type}`) + idx
    })
  })

  return results
}

function processRooms (rooms) {
  const output = []
  let kitchenSeen = false
  let livingCount = 0

  for (let i = 0; i < rooms.length; i++) {
    const current = rooms[i]
    const prev = output[output.length - 1]
    const next = rooms[i + 1]

    let type = current.room_id.replace(/[0-9]/g, '').trim() // "bedroom", "bathroom", etc.

    // 🛏️ Bedroom → Bathroom → Bedroom (merges attached bathroom)
    if (
      prev &&
      next &&
      prev.room_id.startsWith('bedroom') &&
      type === 'bathroom' &&
      next.room_id.startsWith('bedroom')
    ) {
      prev.frames.push(...current.frames, ...next.frames)
      i++ // skip next
      continue
    }

    // 🛏️ Bedroom → Balcony → Bedroom (merges attached balcony)
    if (
      prev &&
      next &&
      prev.room_id.startsWith('bedroom') &&
      (type === 'balcony' || type === 'other') &&
      next.room_id.startsWith('bedroom')
    ) {
      prev.frames.push(...current.frames, ...next.frames)
      i++
      continue
    }

    // 🛋️ Living room → Balcony → Living room (merges attached balcony)
    if (
      prev &&
      next &&
      prev.room_id.startsWith('living room') &&
      (type === 'balcony' || type === 'other') &&
      next.room_id.startsWith('living room')
    ) {
      prev.frames.push(...current.frames, ...next.frames)
      i++
      continue
    }

    // 🛋️ Living room → Kitchen → Living room (merges open kitchen)
    if (
      prev &&
      next &&
      prev.room_id.startsWith('living room') &&
      type.startsWith('kitchen') &&
      next.room_id.startsWith('living room')
    ) {
      prev.frames.push(...current.frames, ...next.frames)
      i++
      continue
    }

    // 🍳 Kitchens → assume only one
    if (type.startsWith('kitchen')) {
      if (kitchenSeen) {
        current.room_id = 'kitchen_main'
      } else {
        current.room_id = 'kitchen_main'
        kitchenSeen = true
      }
    }

    // 🛋️ Living rooms → assign 1 or 2
    if (type.startsWith('living room')) {
      livingCount++
      current.room_id = `living room${livingCount}`
    }

    output.push(current)
  }

  return output
}

// Step 5: Estimate room area using multiple images
async function estimateRoomArea (roomData) {
  const { frames, room_id } = roomData

  // Filter out undefined frames and extract valid frame paths
  const validFrames = frames.filter(f => f && f.frame)

  if (validFrames.length === 0) {
    console.log(`⚠️ No valid frames for ${room_id}`)
    return null
  }

  // Prepare all images for this room
  const imageContents = validFrames.map(frame => {
    const imgPath = path.join(FRAMES_DIR, frame.frame)
    const imgBuffer = fs.readFileSync(imgPath)
    return {
      type: 'image_url',
      image_url: {
        url: `data:image/jpeg;base64,${imgBuffer.toString('base64')}`
      }
    }
  })

  // Extract room type from room_id (e.g., "bedroom9" -> "bedroom")
  const roomType = room_id.replace(/[0-9]/g, '').replace(/_main/g, '').trim()

  // Create a comprehensive prompt for area estimation
  const prompt = `You are an expert real estate assessor analyzing ${validFrames.length} images of a ${roomType}.

These images show different angles and views of the SAME room. Please analyze all the visual cues to estimate the room's area in square feet.

Consider the following factors:
1. Room dimensions visible in the images (estimate length and width)
2. Standard furniture sizes as reference points:
   - Single bed: ~35 sq ft (6.5' x 3.25')
   - Double/Queen bed: ~33-42 sq ft (6.5' x 5-6.5')
   - King bed: ~42 sq ft (6.5' x 6.5')
   - Standard sofa: 15-20 sq ft
   - Dining table for 4: ~20-25 sq ft
   - Kitchen counter depth: typically 2 feet
   - Standard door width: 2.5-3 feet
3. Ceiling height and room proportions
4. Floor tile count if visible (standard tiles are often 2x2 feet)
5. Number of steps/paces the room might take to cross

Based on all ${validFrames.length} images provided, estimate the total area of this ${roomType}.

Provide your response as a JSON object with:
{
  "estimated_area_sqft": <number>,
  "confidence": "low|medium|high",
  "reasoning": "brief explanation of how you estimated the area"
}`

  try {
    const response = await client.chat.completions.create({
      model: 'gpt-4o',
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: prompt }, ...imageContents]
        }
      ],
      max_tokens: 500,
      temperature: 0.3 // Lower temperature for more consistent estimates
    })

    const result = parseGptJson(response.choices?.[0]?.message?.content || '')

    if (result) {
      return {
        room_id,
        room_type: roomType,
        frame_count: validFrames.length,
        ...result
      }
    }

    return null
  } catch (error) {
    console.error(`❌ Error estimating area for ${room_id}:`, error.message)
    return null
  }
}

// Select best images from a room based on quality and content
async function selectBestImages (roomData, topN = 3) {
  const { frames, room_id } = roomData

  // Filter out undefined frames
  const validFrames = frames.filter(f => f && f.frame)

  if (validFrames.length <= topN) {
    // If we have fewer frames than requested, return all
    return validFrames.map(f => f.frame)
  }

  console.log(
    `   🖼️ Selecting top ${topN} images from ${validFrames.length} frames...`
  )

  // Prepare batch analysis for all images
  const imageAnalyses = []

  // Process images in batches to avoid rate limiting
  const batchSize = 5
  for (let i = 0; i < validFrames.length; i += batchSize) {
    const batch = validFrames.slice(i, i + batchSize)

    const batchPromises = batch.map(async frame => {
      const imgPath = path.join(FRAMES_DIR, frame.frame)
      const imgBuffer = fs.readFileSync(imgPath)

      try {
        const response = await client.chat.completions.create({
          model: 'gpt-4o-mini',
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `Evaluate this room image for quality and representativeness. Score it on:

1. IMAGE QUALITY (0-10):
   - Clarity/sharpness (not blurry)
   - Good lighting (not too dark/bright)
   - No major obstructions (people, hands, objects blocking view)
   - Complete room view (not just corner/partial)

2. CONTENT RICHNESS (0-10):
   - Number of visible amenities/features
   - Variety of objects shown
   - How well it represents the room type

3. COMPOSITION (0-10):
   - Wide angle view showing room layout
   - Important features clearly visible
   - Good perspective showing room dimensions

Provide JSON response:
{
  "quality_score": 0-10,
  "content_score": 0-10,
  "composition_score": 0-10,
  "total_score": sum of above,
  "has_people": true/false,
  "is_blurry": true/false,
  "visible_features": ["list", "key", "visible", "items"],
  "recommendation": "brief reason why this is/isn't a good representative image"
}`
                },
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:image/jpeg;base64,${imgBuffer.toString(
                      'base64'
                    )}`
                  }
                }
              ]
            }
          ],
          max_tokens: 300,
          temperature: 0.2
        })

        const analysis = parseGptJson(
          response.choices?.[0]?.message?.content || ''
        )

        if (analysis) {
          imageAnalyses.push({
            frame: frame.frame,
            analysis,
            amenities: frame.room?.amenities || []
          })
        }
      } catch (error) {
        console.warn(`     ⚠️ Failed to analyze ${frame.frame}`)
      }
    })

    await Promise.all(batchPromises)

    // Small delay between batches
    if (i + batchSize < validFrames.length) {
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  }

  // Sort by total score and select top N
  imageAnalyses.sort((a, b) => {
    // Penalize images with people or blur
    const penaltyA =
      (a.analysis.has_people ? 5 : 0) + (a.analysis.is_blurry ? 10 : 0)
    const penaltyB =
      (b.analysis.has_people ? 5 : 0) + (b.analysis.is_blurry ? 10 : 0)

    return (
      b.analysis.total_score - penaltyB - (a.analysis.total_score - penaltyA)
    )
  })

  const bestImages = imageAnalyses.slice(0, topN)

  console.log(`   📸 Selected best images:`)
  bestImages.forEach((img, idx) => {
    console.log(
      `      ${idx + 1}. ${img.frame} (score: ${img.analysis.total_score})`
    )
  })

  return {
    best_images: bestImages.map(img => img.frame),
    image_scores: bestImages.map(img => ({
      frame: img.frame,
      score: img.analysis.total_score,
      has_people: img.analysis.has_people,
      is_blurry: img.analysis.is_blurry,
      recommendation: img.analysis.recommendation
    }))
  }
}

// Step 1: Group all frames by room_id
function groupRoomsByIds (processedFrames) {
  console.log('\n' + '━'.repeat(60))
  console.log('📦 STEP 1: GROUPING FRAMES BY ROOM ID')
  console.log('━'.repeat(60))

  // Consolidate all frames for each room_id
  const rooms = {}
  let totalFrames = 0

  processedFrames.forEach(room => {
    const rid = room.room_id
    let data = rooms[rid] || []
    data = data.concat(room.frames)
    rooms[rid] = data
    totalFrames += room.frames.filter(f => f).length
  })

  // Convert to array format
  const groupedRooms = Object.entries(rooms).map(([rid, frames]) => {
    return { room_id: rid, frames: frames }
  })

  console.log(`\n📊 Grouping Results:`)
  console.log(`   • Input room groups: ${processedFrames.length}`)
  console.log(`   • Unique room IDs: ${groupedRooms.length}`)
  console.log(`   • Total frames: ${totalFrames}`)

  // Show frame counts per room with better formatting
  console.log(`\n📋 Room Details:`)
  const maxIdLength = Math.max(...groupedRooms.map(r => r.room_id.length))

  groupedRooms.forEach(room => {
    const validFrames = room.frames.filter(f => f).length
    const roomType =
      room.room_id.replace(/[0-9]/g, '').replace(/_main/g, '').trim() ||
      'unknown'
    const bar = '█'.repeat(Math.min(validFrames, 20))
    console.log(
      `   ${room.room_id.padEnd(maxIdLength)} │ ${validFrames
        .toString()
        .padStart(2)} frames │ ${bar}`
    )
  })

  return groupedRooms
}

// Step 2: Filter rooms by specific types
function filterRoomsByType (groupedRooms) {
  console.log('\n' + '━'.repeat(60))
  console.log('🔍 STEP 2: FILTERING ROOMS BY TYPE')
  console.log('━'.repeat(60))

  const includedRoomTypes = [
    'bedroom',
    'bathroom',
    'kitchen',
    'living room',
    'balcony',
    'exterior',
    'dining room',
    'study room'
  ]

  console.log('\n🎯 Target Room Types:')
  includedRoomTypes.forEach(type => {
    console.log(`   • ${type}`)
  })

  const filteredRooms = []
  const excludedRooms = []

  groupedRooms.forEach(room => {
    const roomType = room.room_id
      .replace(/[0-9]/g, '')
      .replace(/_main/g, '')
      .trim()

    if (includedRoomTypes.some(type => roomType.startsWith(type))) {
      filteredRooms.push(room)
    } else {
      excludedRooms.push(room)
    }
  })

  console.log('\n📊 Filter Results:')
  console.log(`   ✅ Included: ${filteredRooms.length} rooms`)
  console.log(`   ❌ Excluded: ${excludedRooms.length} rooms`)
  console.log(`   📁 Total: ${groupedRooms.length} rooms`)

  if (excludedRooms.length > 0) {
    console.log('\n🚫 Excluded Rooms:')
    excludedRooms.forEach(room => {
      const frameCount = room.frames.filter(f => f).length
      console.log(`   • ${room.room_id} (${frameCount} frames)`)
    })
  }

  return filteredRooms
}

// Combined function to analyze room (area estimation + best image selection)
async function analyzeRoomComprehensive (roomData) {
  const { frames, room_id } = roomData

  // Filter out undefined frames
  const validFrames = frames.filter(f => f && f.frame)

  if (validFrames.length === 0) {
    console.log(`      ⚠️ No valid frames for ${room_id}`)
    return null
  }

  console.log(`      • Preparing ${validFrames.length} images for analysis...`)

  // Extract room type from room_id
  const roomType = room_id.replace(/[0-9]/g, '').replace(/_main/g, '').trim()

  // Prepare all images with identifiers
  const imageContents = validFrames.map((frame, idx) => {
    const imgPath = path.join(FRAMES_DIR, frame.frame)
    const imgBuffer = fs.readFileSync(imgPath)
    return {
      type: 'image_url',
      image_url: {
        url: `data:image/jpeg;base64,${imgBuffer.toString('base64')}`
      }
    }
  })

  // Create list of image names for reference
  const imageList = validFrames
    .map((frame, idx) => `Image ${idx + 1}: ${frame.frame}`)
    .join('\n')

  // Comprehensive prompt for both tasks
  const prompt = `You are an expert real estate assessor analyzing ${validFrames.length} images of a ${roomType}.

IMAGES PROVIDED:
${imageList}

Please perform TWO tasks:

TASK 1 - AREA ESTIMATION:
Analyze all images to estimate the room's total area in square feet. Consider:
- Room dimensions visible in the images (estimate length and width)
- Standard furniture sizes as reference:
  • Single bed: ~35 sq ft (6.5' x 3.25')
  • Double/Queen bed: ~33-42 sq ft
  • King bed: ~42 sq ft
  • Standard sofa: 15-20 sq ft
  • Dining table for 4: ~20-25 sq ft
  • Kitchen counter depth: typically 2 feet
  • Standard door width: 2.5-3 feet
- Ceiling height and room proportions
- Floor tile count if visible (standard tiles are often 2x2 feet)

TASK 2 - IMAGE QUALITY ASSESSMENT:
Evaluate each image and select the TOP 3 best images for showcasing this room. For each image consider:
- ensure multiple viewports of the room are covered to give a complete view of the room
- Clarity/sharpness (not blurry)
- Lighting quality
- No obstructions (people, hands blocking view)
- Complete room view (not just corners)
- Number of visible features/amenities
- Wide angle showing room layout
- Good perspective for understanding dimensions

Provide response as JSON:
{
  "area_estimation": {
    "estimated_area_sqft": <number>,
    "confidence": "low|medium|high",
    "reasoning": "brief explanation of area calculation"
  },
  "best_images": [
    {
      "image_name": "scene-XXX.jpg",
      "rank": 1,
      "score": <1-30>,
      "has_people": true/false,
      "is_blurry": true/false,
      "reason": "why this image was selected"
    },
    {
      "image_name": "scene-XXX.jpg",
      "rank": 2,
      "score": <1-30>,
      "has_people": true/false,
      "is_blurry": true/false,
      "reason": "why this image was selected"
    },
    {
      "image_name": "scene-XXX.jpg",
      "rank": 3,
      "score": <1-30>,
      "has_people": true/false,
      "is_blurry": true/false,
      "reason": "why this image was selected"
    }
  ],
  "excluded_images": ["list of image names not selected and main reason (e.g., 'scene-002.jpg: blurry', 'scene-005.jpg: has people')"]
}`

  try {
    const response = await client.chat.completions.create({
      model: 'gpt-4o',
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: prompt }, ...imageContents]
        }
      ],
      max_tokens: 1000,
      temperature: 0.3
    })

    const result = parseGptJson(response.choices?.[0]?.message?.content || '')

    if (result) {
      return {
        room_id,
        room_type: roomType,
        frame_count: validFrames.length,
        estimated_area_sqft: result.area_estimation.estimated_area_sqft,
        confidence: result.area_estimation.confidence,
        area_reasoning: result.area_estimation.reasoning,
        best_images: result.best_images.map(img => img.image_name),
        image_scores: result.best_images.map(img => ({
          frame: img.image_name,
          rank: img.rank,
          score: img.score,
          has_people: img.has_people,
          is_blurry: img.is_blurry,
          reason: img.reason
        })),
        excluded_images: result.excluded_images || []
      }
    }

    return null
  } catch (error) {
    console.error(`     ❌ Error analyzing ${room_id}:`, error.message)
    return null
  }
}

// Step 3: Analyze all filtered rooms (area + best images in one call)
async function analyzeFilteredRooms (filteredRooms) {
  console.log('\n' + '━'.repeat(60))
  console.log('🔬 STEP 3: COMPREHENSIVE ROOM ANALYSIS')
  console.log('━'.repeat(60))
  console.log('\nAnalyzing area and selecting best images for each room...')

  const roomAnalyses = []
  let currentRoom = 0

  for (const room of filteredRooms) {
    currentRoom++
    const frameCount = room.frames.filter(f => f).length
    const roomType = room.room_id
      .replace(/[0-9]/g, '')
      .replace(/_main/g, '')
      .trim()

    console.log(
      `\n[${currentRoom}/${filteredRooms.length}] Processing: ${room.room_id}`
    )
    console.log(`   • Type: ${roomType}`)
    console.log(`   • Frames: ${frameCount}`)
    console.log(`   • Status: Sending to AI...`)

    const analysis = await analyzeRoomComprehensive(room)

    if (analysis) {
      roomAnalyses.push(analysis)
      console.log(`   ✅ Analysis Complete:`)
      console.log(`      - Area: ${analysis.estimated_area_sqft} sq ft`)
      console.log(`      - Confidence: ${analysis.confidence}`)
      console.log(
        `      - Best images selected: ${analysis.best_images.length}`
      )

      if (analysis.best_images.length > 0) {
        console.log(`      - Top image: ${analysis.best_images[0]}`)
      }

      if (analysis.excluded_images && analysis.excluded_images.length > 0) {
        console.log(
          `      - Excluded: ${analysis.excluded_images.length} images`
        )
      }
    } else {
      console.log(`   ❌ Analysis Failed - Skipping room`)
    }

    // Small delay to avoid rate limiting
    if (currentRoom < filteredRooms.length) {
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
  }

  const totalArea = roomAnalyses.reduce(
    (sum, room) => sum + room.estimated_area_sqft,
    0
  )

  console.log('\n' + '─'.repeat(60))
  console.log('📈 Analysis Complete:')
  console.log(
    `   • Rooms analyzed: ${roomAnalyses.length}/${filteredRooms.length}`
  )
  console.log(`   • Total area calculated: ${totalArea} sq ft`)
  console.log(
    `   • Average area per room: ${Math.round(
      totalArea / roomAnalyses.length
    )} sq ft`
  )
  console.log('─'.repeat(60))

  return roomAnalyses
}

// Step 3: Calculate area for each filtered room (DEPRECATED - kept for backward compatibility)
async function calculateRoomAreas (filteredRooms) {
  console.log('\n📐 Step 3: Calculating areas for filtered rooms')

  const roomsWithAreas = []

  for (const room of filteredRooms) {
    console.log(
      `   Analyzing ${room.room_id} (${
        room.frames.filter(f => f).length
      } frames)...`
    )

    const areaEstimate = await estimateRoomArea(room)

    if (areaEstimate) {
      roomsWithAreas.push({
        ...room,
        area_estimate: areaEstimate
      })
      console.log(
        `     ✅ Area: ${areaEstimate.estimated_area_sqft} sq ft (${areaEstimate.confidence} confidence)`
      )
    } else {
      console.log(`     ⚠️ Could not estimate area`)
    }

    // Small delay to avoid rate limiting
    await new Promise(resolve => setTimeout(resolve, 500))
  }

  const totalArea = roomsWithAreas.reduce(
    (sum, room) => sum + room.area_estimate.estimated_area_sqft,
    0
  )

  console.log(`   Total calculated area: ${totalArea} sq ft`)

  return roomsWithAreas
}

// Step 4: Select best images for each room
async function selectBestImagesForRooms (roomsWithAreas) {
  console.log('\n🖼️ Step 4: Selecting best images for each room')

  const finalRoomAnalyses = []

  for (const room of roomsWithAreas) {
    console.log(`   Processing images for ${room.room_id}...`)

    const bestImageData = await selectBestImages(room, 3)

    const analysis = {
      room_id: room.room_id,
      room_type: room.area_estimate.room_type,
      frame_count: room.frames.filter(f => f).length,
      estimated_area_sqft: room.area_estimate.estimated_area_sqft,
      confidence: room.area_estimate.confidence,
      reasoning: room.area_estimate.reasoning,
      best_images: bestImageData.best_images || bestImageData,
      image_scores: bestImageData.image_scores || []
    }

    finalRoomAnalyses.push(analysis)

    // Small delay to avoid rate limiting
    await new Promise(resolve => setTimeout(resolve, 500))
  }

  console.log(
    `   Completed image selection for ${finalRoomAnalyses.length} rooms`
  )

  return finalRoomAnalyses
}

// Generate summary report
function generateSummaryReport (roomAnalyses) {
  console.log('\n' + '═'.repeat(60))
  console.log('📊 FINAL ROOM ANALYSIS SUMMARY')
  console.log('═'.repeat(60))

  // Group by room type
  const roomTypeGroups = {}
  roomAnalyses.forEach(room => {
    const type = room.room_type
    if (!roomTypeGroups[type]) {
      roomTypeGroups[type] = []
    }
    roomTypeGroups[type].push(room)
  })

  // Display by room type
  Object.entries(roomTypeGroups)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .forEach(([type, rooms]) => {
      console.log(`\n🏠 ${type.toUpperCase()}S (${rooms.length}):`)
      console.log('   ' + '─'.repeat(50))

      rooms.forEach(room => {
        const areaStr = room.estimated_area_sqft.toString().padStart(4)
        const confidenceEmoji =
          room.confidence === 'high'
            ? '🟢'
            : room.confidence === 'medium'
            ? '🟡'
            : '🔴'

        console.log(
          `   ${room.room_id.padEnd(
            15
          )} │ ${areaStr} sq ft │ ${confidenceEmoji} ${room.confidence}`
        )

        if (room.best_images && room.best_images.length > 0) {
          console.log(`                    └─ Best: ${room.best_images[0]}`)
        }
      })

      const subtotal = rooms.reduce((sum, r) => sum + r.estimated_area_sqft, 0)
      const avgArea = Math.round(subtotal / rooms.length)
      console.log('   ' + '─'.repeat(50))
      console.log(`   Subtotal: ${subtotal} sq ft (Avg: ${avgArea} sq ft)`)
    })

  const totalArea = roomAnalyses.reduce(
    (sum, room) => sum + room.estimated_area_sqft,
    0
  )

  console.log('\n' + '═'.repeat(60))
  console.log('📈 PROPERTY TOTALS:')
  console.log(`   • Total Area: ${totalArea} sq ft`)
  console.log(`   • Rooms Analyzed: ${roomAnalyses.length}`)
  console.log(
    `   • Average Room Size: ${Math.round(
      totalArea / roomAnalyses.length
    )} sq ft`
  )

  // Show confidence distribution
  const confidenceCounts = { high: 0, medium: 0, low: 0 }
  roomAnalyses.forEach(room => {
    confidenceCounts[room.confidence]++
  })
  console.log(
    `   • Confidence: ${confidenceCounts.high} high, ${confidenceCounts.medium} medium, ${confidenceCounts.low} low`
  )
  console.log('═'.repeat(60))

  return {
    room_analyses: roomAnalyses,
    total_area: totalArea,
    room_count: roomAnalyses.length,
    summary_by_type: roomTypeGroups
  }
}

// Prepare final output structure with all rooms
function prepareFinalOutput (allRooms, filteredRoomIds, analyzedRooms) {
  // Create a map of analyzed rooms for quick lookup
  const analyzedRoomsMap = {}
  analyzedRooms.forEach(room => {
    analyzedRoomsMap[room.room_id] = room
  })

  // Separate filtered vs other rooms
  const filteredRooms = []
  const otherRooms = []

  allRooms.forEach(room => {
    const roomId = room.room_id
    const allImages = room.frames.filter(f => f && f.frame).map(f => f.frame)

    if (filteredRoomIds.includes(roomId)) {
      // This is a filtered/analyzed room
      const analysis = analyzedRoomsMap[roomId]

      if (analysis) {
        // Separate selected images from other images
        const selectedImages = analysis.best_images || []
        const otherImages = allImages.filter(
          img => !selectedImages.includes(img)
        )

        filteredRooms.push({
          room_id: roomId,
          room_type: analysis.room_type,
          estimated_area_sqft: analysis.estimated_area_sqft,
          confidence: analysis.confidence,
          area_reasoning: analysis.area_reasoning,
          selectedImages: selectedImages,
          otherImages: otherImages,
          image_scores: analysis.image_scores || [],
          total_frames: allImages.length
        })
      } else {
        // Filtered but not analyzed (maybe had no valid frames)
        filteredRooms.push({
          room_id: roomId,
          room_type: roomId.replace(/[0-9]/g, '').replace(/_main/g, '').trim(),
          estimated_area_sqft: null,
          confidence: null,
          area_reasoning: 'Not analyzed',
          selectedImages: [],
          otherImages: allImages,
          image_scores: [],
          total_frames: allImages.length
        })
      }
    } else {
      // This is a non-filtered room
      otherRooms.push({
        room_id: roomId,
        room_type: roomId.replace(/[0-9]/g, '').replace(/_main/g, '').trim(),
        images: allImages,
        total_frames: allImages.length
      })
    }
  })

  // Calculate statistics
  const analyzedCount = filteredRooms.filter(
    r => r.estimated_area_sqft !== null
  ).length
  const totalArea = filteredRooms.reduce(
    (sum, r) => sum + (r.estimated_area_sqft || 0),
    0
  )

  console.log('\n' + '━'.repeat(60))
  console.log('📈 FINAL DATA PREPARATION')
  console.log('━'.repeat(60))
  console.log('\nOrganizing all rooms for output...')
  console.log(`\n📊 Room Distribution:`)
  console.log(`   • Total rooms in property: ${allRooms.length}`)
  console.log(`   • Filtered for analysis: ${filteredRooms.length}`)
  console.log(`   • Successfully analyzed: ${analyzedCount}`)
  console.log(`   • Excluded from analysis: ${otherRooms.length}`)

  if (otherRooms.length > 0) {
    console.log(`\n🗂️ Excluded Room Types:`)
    const excludedTypes = {}
    otherRooms.forEach(room => {
      const type = room.room_type || 'unknown'
      excludedTypes[type] = (excludedTypes[type] || 0) + 1
    })
    Object.entries(excludedTypes).forEach(([type, count]) => {
      console.log(`   • ${type}: ${count} room(s)`)
    })
  }

  return {
    filteredRooms,
    otherRooms,
    statistics: {
      total_rooms: allRooms.length,
      filtered_rooms: filteredRooms.length,
      analyzed_rooms: analyzedCount,
      other_rooms: otherRooms.length,
      total_estimated_area_sqft: totalArea
    }
  }
}

async function main () {
  console.log('\n' + '═'.repeat(60))
  console.log('🏡 PROPERTY ANALYSIS SYSTEM')
  console.log('═'.repeat(60))
  console.log('\nStarting property video analysis...')
  console.log(`Input video: ${INPUT_VIDEO}`)
  console.log(`Frames directory: ${FRAMES_DIR}`)

  // Check if frames already exist, if not extract them
  const framesExist =
    fs.existsSync(FRAMES_DIR) &&
    fs.readdirSync(FRAMES_DIR).filter(f => f.endsWith('.jpg')).length > 0

  if (!framesExist) {
    console.log('\n🎬 Extracting frames from video...')
    await extractScenes(INPUT_VIDEO, FRAMES_DIR)
  } else {
    console.log('\n✓ Frames already extracted, skipping extraction...')
  }

  console.log('\n⏱️ Parsing timestamps...')
  const timestamps = parseTimestamps()
  console.log(`   Found ${timestamps.length} timestamp entries`)

  console.log('\n🤖 Starting AI classification of frames...')
  const results = await classifyFrames()
  console.log(`   Classified ${results.length} frames`)

  // Run clustering

  // const clusters = await clusterFrames();
  // console.log("✅ Frame clusters:");
  // clusters.forEach((c, i) => {
  //   console.log(`Cluster ${i + 1}:`, c);
  // });

  // fs.writeFileSync("frame_clusters.json", JSON.stringify(clusters, null, 2));
  // console.log("✅ Saved frame_clusters.json");

  console.log('\n🔧 Building timeline from results...')
  const timeline = buildTimeline(results, timestamps)
  console.log(`   Created ${timeline.length} timeline entries`)

  console.log('\n🔗 Grouping consecutive frames by room type...')
  const allGroupedFrames = groupFrames(timeline)
  const groupedFrames = allGroupedFrames.filter(
    x => !x.room_id.startsWith('invalid')
  )
  console.log(
    `   Found ${allGroupedFrames.length} groups (${groupedFrames.length} valid)`
  )

  console.log('\n🏠 Processing room sequences...')
  const processedFrames = processRooms(groupedFrames)
  console.log(`   Processed into ${processedFrames.length} final room groups`)

  // Log processed frames in a readable format instead of JSON
  console.log('\n📋 Processed Frames Summary:')
  console.log(`   Total room groups: ${processedFrames.length}`)
  const totalProcessedFrames = processedFrames.reduce(
    (sum, r) => sum + r.frames.filter(f => f).length,
    0
  )
  console.log(`   Total frames: ${totalProcessedFrames}`)

  // Step-by-step room analysis pipeline
  console.log('\n' + '='.repeat(60))
  console.log('🏡 STARTING ROOM ANALYSIS PIPELINE')
  console.log('='.repeat(60))

  // Step 1: Group rooms by room_id
  const groupedRooms = groupRoomsByIds(processedFrames)

  // Step 2: Filter rooms by specific types
  const filteredRooms = filterRoomsByType(groupedRooms)
  const filteredRoomIds = filteredRooms.map(r => r.room_id)

  // Step 3: Comprehensive analysis (area + best images in one API call)
  const finalRoomAnalyses = await analyzeFilteredRooms(filteredRooms)

  // Generate final summary report
  const summaryReport = generateSummaryReport(finalRoomAnalyses)

  // Prepare final output with all rooms (filtered and non-filtered)
  const finalOutput = prepareFinalOutput(
    groupedRooms,
    filteredRoomIds,
    finalRoomAnalyses
  )

  // Save all results with the new structure
  fs.writeFileSync(
    'timeline.json',
    JSON.stringify(
      {
        // Original data for reference
        timeline,
        groupedFrames,
        processedFrames,

        // New structured output
        filteredRooms: finalOutput.filteredRooms,
        otherRooms: finalOutput.otherRooms,

        // Summary statistics
        statistics: finalOutput.statistics,
        summary_by_type: summaryReport.summary_by_type
      },
      null,
      2
    )
  )

  console.log('\n' + '═'.repeat(60))
  console.log('✅ PIPELINE COMPLETE!')
  console.log('═'.repeat(60))
  console.log('\n📁 Results saved to: timeline.json')
  console.log('\n📊 Final Summary:')
  console.log(
    `   • Filtered rooms: ${finalOutput.filteredRooms.length} (analyzed for area)`
  )
  console.log(
    `   • Other rooms: ${finalOutput.otherRooms.length} (not analyzed)`
  )
  console.log(
    `   • Total property area: ${finalOutput.statistics.total_estimated_area_sqft} sq ft`
  )
  console.log(`   • Data structure includes:`)
  console.log(`     - Selected best images for each room`)
  console.log(`     - Area estimations with confidence levels`)
  console.log(`     - Complete frame listings for all rooms`)
  console.log('\n🎉 Analysis complete! Check timeline.json for full results.')
  console.log('═'.repeat(60))
}

main().catch(err => {
  console.error('\n' + '═'.repeat(60))
  console.error('❌ ERROR: Pipeline failed!')
  console.error('═'.repeat(60))
  console.error('\nError details:')
  console.error(err)
  console.error('\n💡 Troubleshooting tips:')
  console.error('   • Check if frames exist in:', FRAMES_DIR)
  console.error('   • Verify OpenAI API key is valid')
  console.error('   • Ensure input video exists:', INPUT_VIDEO)
  console.error('   • Check network connection for API calls')
  process.exit(1)
})
