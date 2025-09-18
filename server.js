import express from 'express'
import multer from 'multer'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { exec, spawn } from 'child_process'
import util from 'util'
import cors from 'cors'
import { createReadStream } from 'fs'
import readline from 'readline'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
const PORT = 3000

// Enable CORS for all origins
app.use(cors())
app.use(express.json())
app.use(express.static('.'))

// Configure multer for video upload
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, '.')
  },
  filename: (req, file, cb) => {
    cb(null, 'input.mp4') // Always save as input.mp4
  }
})

const upload = multer({
  storage: storage,
  fileFilter: (req, file, cb) => {
    // Accept video files only
    if (file.mimetype.startsWith('video/')) {
      cb(null, true)
    } else {
      cb(new Error('Only video files are allowed!'), false)
    }
  },
  limits: {
    fileSize: 500 * 1024 * 1024 // 500MB limit
  }
})

const execPromise = util.promisify(exec)

// Serve the upload page
app.get('/', (req, res) => {
  console.log('sdfsdfsdfsdfsd')
  res.sendFile(path.join(__dirname, 'upload.html'))
})

// Serve the viewer page
app.get('/viewer', (req, res) => {
  res.sendFile(path.join(__dirname, 'room-viewer.html'))
})

// Video upload and processing endpoint
app.post('/upload-video', upload.single('video'), async (req, res) => {
  try {
    console.log('Video uploaded successfully:', req.file.filename)

    // Send immediate response that upload was successful
    res.json({
      success: true,
      message: 'Video uploaded successfully. Processing started...',
      filename: req.file.filename
    })

    // Start processing in background
    processVideo()
  } catch (error) {
    console.error('Upload error:', error)
    res.status(500).json({
      success: false,
      error: error.message
    })
  }
})

// Processing status endpoint
app.get('/processing-status', (req, res) => {
  const statusFile = 'processing-status.json'

  if (fs.existsSync(statusFile)) {
    const status = JSON.parse(fs.readFileSync(statusFile, 'utf8'))
    res.json(status)
  } else {
    res.json({
      status: 'idle',
      message: 'No processing in progress'
    })
  }
})

// Get timeline data
app.get('/timeline-data', (req, res) => {
  const timelineFile = 'timeline.json'

  if (fs.existsSync(timelineFile)) {
    const data = JSON.parse(fs.readFileSync(timelineFile, 'utf8'))
    res.json(data)
  } else {
    res.status(404).json({
      error: 'Timeline data not found. Please process a video first.'
    })
  }
})

// Get processing log
app.get('/processing-log', (req, res) => {
  const logFile = 'processing.log'

  if (fs.existsSync(logFile)) {
    res.setHeader('Content-Type', 'text/plain')
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="processing.log"'
    )
    const stream = fs.createReadStream(logFile)
    stream.pipe(res)
  } else {
    res.status(404).send('No processing log available')
  }
})

// Process video function
async function processVideo () {
  const statusFile = 'processing-status.json'
  const logFile = 'processing.log'

  // Create or clear log file
  fs.writeFileSync(logFile, '')

  try {
    // Update status
    updateStatus('processing', 'Starting video processing...', null, [])

    // Clean up frames directory
    const framesDir = 'frames'
    if (fs.existsSync(framesDir)) {
      console.log('Cleaning up old frames...')
      await execPromise(`rm -rf ${framesDir}`)
    }
    fs.mkdirSync(framesDir, { recursive: true })

    updateStatus('processing', 'Extracting frames from video...', null, [
      'Cleaning up old frames...'
    ])

    // Extract frames using FFmpeg with streaming output
    console.log('Extracting frames...')
    await new Promise((resolve, reject) => {
      const ffmpegCmd = spawn('ffmpeg', [
        '-i',
        'input.mp4',
        '-vf',
        'fps=1/1,scale=640:-1',
        '-fps_mode',
        'vfr',
        '-q:v',
        '2',
        '-pix_fmt',
        'yuvj420p',
        'frames/scene-%03d.jpg',
        '-hide_banner',
        '-loglevel',
        'info'
      ])

      let frameCount = 0
      ffmpegCmd.stderr.on('data', data => {
        const output = data.toString()
        // Look for frame extraction progress
        if (output.includes('frame=')) {
          const frameMatch = output.match(/frame=\s*(\d+)/)
          if (frameMatch) {
            frameCount = parseInt(frameMatch[1])
            updateStatus(
              'processing',
              `Extracting frames... (${frameCount} frames extracted)`,
              null,
              [`Frame ${frameCount} extracted`]
            )
          }
        }
        fs.appendFileSync(logFile, output)
      })

      ffmpegCmd.on('close', code => {
        if (code === 0) {
          resolve()
        } else {
          reject(new Error(`FFmpeg exited with code ${code}`))
        }
      })

      ffmpegCmd.on('error', reject)
    })

    // Count extracted frames
    const frameFiles = fs.readdirSync(framesDir).filter(f => f.endsWith('.jpg'))
    console.log(`Extracted ${frameFiles.length} frames`)

    updateStatus(
      'processing',
      `Extracted ${frameFiles.length} frames. Starting AI analysis...`,
      10,
      [`Successfully extracted ${frameFiles.length} frames`]
    )

    // Run the main processing script with streaming output
    console.log('Running main processing pipeline...')

    await new Promise((resolve, reject) => {
      const processCmd = spawn('node', ['index2.js'], {
        env: { ...process.env }
      })

      let outputBuffer = []
      let currentStep = ''
      let progressPercent = 10
      let lastUpdateTime = Date.now()

      // Function to parse and update status based on output
      const parseOutput = line => {
        // Append to log file
        fs.appendFileSync(logFile, line + '\n')

        // Keep last 30 lines for display (increased from 10)
        outputBuffer.push(line)
        if (outputBuffer.length > 30) {
          outputBuffer.shift()
        }

        // Always include important lines with progress info
        let forceUpdate = false

        // Parse different stages from index2.js output with more detail
        if (line.includes('PROPERTY ANALYSIS SYSTEM')) {
          currentStep = '🚀 Initializing property analysis system...'
          progressPercent = 15
          forceUpdate = true
        } else if (line.includes('Starting property video analysis')) {
          currentStep = '📹 Loading video for analysis...'
          forceUpdate = true
        } else if (line.includes('Input video:')) {
          currentStep = `📁 Video file: ${line
            .split(':')
            .slice(1)
            .join(':')
            .trim()}`
          forceUpdate = true
        } else if (line.includes('Frames directory:')) {
          currentStep = `📂 Output directory: ${line
            .split(':')
            .slice(1)
            .join(':')
            .trim()}`
          forceUpdate = true
        } else if (line.includes('Frames already extracted')) {
          currentStep = '✅ Using existing frames, skipping extraction...'
          progressPercent = 20
          forceUpdate = true
        } else if (line.includes('Extracting frames from video')) {
          currentStep = '🎬 Starting frame extraction from video...'
          progressPercent = 20
          forceUpdate = true
        } else if (line.includes('Parsing timestamps')) {
          currentStep = '⏱️ Parsing video timestamps and metadata...'
          progressPercent = 25
          forceUpdate = true
        } else if (
          line.includes('Found') &&
          line.includes('timestamp entries')
        ) {
          currentStep = `📊 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('Starting AI classification')) {
          currentStep = '🤖 Initializing AI classification model...'
          progressPercent = 30
          forceUpdate = true
        } else if (line.includes('Classifying frames using AI')) {
          currentStep = '🏷️ AI is identifying rooms and amenities...'
          forceUpdate = true
        } else if (line.includes('Total frames to classify')) {
          currentStep = `📸 ${line.trim()}`
          forceUpdate = true
        } else if (
          line.includes('Progress:') &&
          line.includes('frames classified')
        ) {
          const match = line.match(/(\d+)\/(\d+) frames classified/)
          if (match) {
            const current = parseInt(match[1])
            const total = parseInt(match[2])
            progressPercent = 30 + (current / total) * 20 // 30-50%
            currentStep = `🔍 AI Classification: Analyzing frame ${current} of ${total}...`
            forceUpdate = true
          }
        } else if (line.includes('Classification complete')) {
          currentStep = '✅ AI Classification completed successfully!'
          progressPercent = 50
          forceUpdate = true
        } else if (line.includes('frames processed')) {
          currentStep = `✨ ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('Building timeline')) {
          currentStep = '🔨 Building timeline from analysis results...'
          progressPercent = 55
          forceUpdate = true
        } else if (
          line.includes('Created') &&
          line.includes('timeline entries')
        ) {
          currentStep = `📝 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('Grouping consecutive frames')) {
          currentStep = '🔗 Grouping consecutive frames by room type...'
          progressPercent = 60
          forceUpdate = true
        } else if (line.includes('Found') && line.includes('groups')) {
          currentStep = `📊 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('Processing room sequences')) {
          currentStep = '🏠 Processing and merging room sequences...'
          progressPercent = 65
          forceUpdate = true
        } else if (line.includes('Processed into')) {
          currentStep = `✨ ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('Total room groups:')) {
          currentStep = `📊 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('ROOM ANALYSIS PIPELINE')) {
          currentStep = '🎯 Starting detailed room-by-room analysis...'
          progressPercent = 70
          forceUpdate = true
        } else if (line.includes('GROUPING FRAMES BY ROOM ID')) {
          currentStep = '📦 Consolidating all frames by room ID...'
          progressPercent = 75
          forceUpdate = true
        } else if (line.includes('Input room groups:')) {
          currentStep = `📥 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('Unique room IDs:')) {
          currentStep = `🔢 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('Room Details:')) {
          currentStep = '📋 Processing individual room details...'
          forceUpdate = true
        } else if (line.includes('│') && line.includes('frames')) {
          // Room detail lines
          currentStep = `🏠 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('FILTERING ROOMS BY TYPE')) {
          currentStep = '🔍 Filtering rooms for detailed analysis...'
          progressPercent = 80
          forceUpdate = true
        } else if (line.includes('Target Room Types:')) {
          currentStep = '🎯 Identifying target room types...'
          forceUpdate = true
        } else if (line.includes('✅ Included:')) {
          currentStep = `${line.trim()}`
          forceUpdate = true
        } else if (line.includes('❌ Excluded:')) {
          currentStep = `${line.trim()}`
          forceUpdate = true
        } else if (line.includes('COMPREHENSIVE ROOM ANALYSIS')) {
          currentStep = '🔬 Starting comprehensive AI room analysis...'
          progressPercent = 85
          forceUpdate = true
        } else if (line.includes('Processing:') && line.includes('/')) {
          // Extract room processing progress
          const match = line.match(/\[(\d+)\/(\d+)\] Processing: (.+)/)
          if (match) {
            const current = parseInt(match[1])
            const total = parseInt(match[2])
            const roomId = match[3]
            progressPercent = 85 + (current / total) * 10 // 85-95%
            currentStep = `🏠 Analyzing room ${current}/${total}: ${roomId}`
            forceUpdate = true
          }
        } else if (line.includes('• Type:')) {
          currentStep = `${line.trim()}`
          forceUpdate = true
        } else if (line.includes('• Frames:')) {
          currentStep = `${line.trim()}`
          forceUpdate = true
        } else if (line.includes('• Status:')) {
          currentStep = `${line.trim()}`
          forceUpdate = true
        } else if (
          line.includes('Preparing') &&
          line.includes('images for analysis')
        ) {
          currentStep = `📸 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('Analysis Complete:')) {
          currentStep = '✅ Room analysis complete!'
          forceUpdate = true
        } else if (line.includes('- Area:') && line.includes('sq ft')) {
          currentStep = `📏 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('- Confidence:')) {
          currentStep = `📊 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('- Best images selected:')) {
          currentStep = `🖼️ ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('- Top image:')) {
          currentStep = `⭐ ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('Analysis Failed')) {
          currentStep = `⚠️ ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('FINAL DATA PREPARATION')) {
          currentStep = '📈 Preparing final analysis output...'
          progressPercent = 96
          forceUpdate = true
        } else if (line.includes('Organizing all rooms')) {
          currentStep = '🗂️ Organizing room data for display...'
          forceUpdate = true
        } else if (line.includes('Room Distribution:')) {
          currentStep = '📊 Calculating room distribution...'
          forceUpdate = true
        } else if (line.includes('• Total')) {
          currentStep = `${line.trim()}`
          forceUpdate = true
        } else if (line.includes('• Filtered')) {
          currentStep = `${line.trim()}`
          forceUpdate = true
        } else if (line.includes('• Successfully')) {
          currentStep = `${line.trim()}`
          forceUpdate = true
        } else if (line.includes('PIPELINE COMPLETE')) {
          currentStep = '🎉 Analysis pipeline completed successfully!'
          progressPercent = 100
          forceUpdate = true
        } else if (line.includes('Results saved to:')) {
          currentStep = `💾 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('Final Summary:')) {
          currentStep = '📊 Generating final summary...'
          forceUpdate = true
        } else if (line.includes('Total property area:')) {
          currentStep = `🏡 ${line.trim()}`
          forceUpdate = true
        } else if (line.includes('Analysis complete!')) {
          currentStep = '✨ Analysis complete! Results ready for viewing.'
          progressPercent = 100
          forceUpdate = true
        } else if (line.includes('ERROR') || line.includes('Error')) {
          currentStep = `❌ ${line}`
          forceUpdate = true
        } else if (
          line.trim() &&
          !line.includes('═') &&
          !line.includes('━') &&
          !line.includes('─')
        ) {
          // Include any other non-separator lines for more details
          if (!currentStep.includes(line.substring(0, 20))) {
            // Avoid duplicates
            forceUpdate = true
          }
        }

        // Update status with current step and output buffer
        // Send updates at least every 500ms or when important changes occur
        const now = Date.now()
        if (forceUpdate || now - lastUpdateTime > 500) {
          updateStatus('processing', currentStep, progressPercent, outputBuffer)
          lastUpdateTime = now
        }
      }

      // Handle stdout
      processCmd.stdout.on('data', data => {
        const lines = data
          .toString()
          .split('\n')
          .filter(line => line.trim())
        lines.forEach(parseOutput)
      })

      // Handle stderr
      processCmd.stderr.on('data', data => {
        const lines = data
          .toString()
          .split('\n')
          .filter(line => line.trim())
        lines.forEach(line => {
          console.error('Process error:', line)
          parseOutput(`ERROR: ${line}`)
        })
      })

      processCmd.on('close', code => {
        if (code === 0) {
          console.log('Process completed successfully')
          resolve()
        } else {
          reject(new Error(`Process exited with code ${code}`))
        }
      })

      processCmd.on('error', error => {
        console.error('Process spawn error:', error)
        reject(error)
      })
    })

    // Check if timeline.json was created
    if (fs.existsSync('timeline.json')) {
      console.log('✅ Timeline.json created successfully')

      // Try to detect property type
      let propertyTypeMsg = ''
      try {
        const timelineData = JSON.parse(
          fs.readFileSync('timeline.json', 'utf8')
        )
        const propertyInfo = detectPropertyType(timelineData)
        if (propertyInfo) {
          propertyTypeMsg = `Property Type: ${propertyInfo}`
        }
      } catch (e) {
        // Ignore if we can't parse
      }

      updateStatus(
        'completed',
        'Processing completed successfully!',
        100,
        [
          'Analysis complete!',
          'Results saved to timeline.json',
          propertyTypeMsg || 'Ready for viewing'
        ].filter(Boolean)
      )
    } else {
      throw new Error('Timeline.json was not created')
    }
  } catch (error) {
    console.error('Processing error:', error)
    updateStatus('error', `Processing failed: ${error.message}`, null, [
      error.message
    ])
  }
}

// Detect property type from timeline data
function detectPropertyType (data) {
  let bedroomCount = 0
  let livingRoomCount = 0
  let kitchenCount = 0
  let bathroomCount = 0

  const allRooms = [...(data.filteredRooms || []), ...(data.otherRooms || [])]

  allRooms.forEach(room => {
    const roomId = room.room_id.toLowerCase()
    const roomType = (
      room.room_type ||
      roomId.replace(/[0-9]/g, '').replace(/_main/g, '').trim()
    ).toLowerCase()

    if (roomType.includes('bedroom')) {
      bedroomCount++
    } else if (
      roomType.includes('living room') ||
      roomType.includes('living')
    ) {
      livingRoomCount++
    } else if (roomType.includes('kitchen')) {
      kitchenCount++
    } else if (roomType.includes('bathroom')) {
      bathroomCount++
    }
  })

  let propertyType = ''

  if (livingRoomCount >= 1) {
    if (bedroomCount === 1) {
      propertyType = '1 BHK'
    } else if (bedroomCount === 2) {
      propertyType = '2 BHK'
    } else if (bedroomCount === 3) {
      propertyType = '3 BHK'
    } else if (bedroomCount === 4) {
      propertyType = '4 BHK'
    } else if (bedroomCount > 4) {
      propertyType = `${bedroomCount} BHK`
    }
  } else if (bedroomCount === 1 && kitchenCount >= 1) {
    propertyType = '1 RK'
  }

  if (propertyType && bathroomCount > 0) {
    propertyType += ` + ${bathroomCount}T`
  }

  return propertyType
}

// Update processing status
function updateStatus (status, message, progress = null, logs = []) {
  const statusData = {
    status,
    message,
    progress,
    logs,
    timestamp: new Date().toISOString()
  }

  fs.writeFileSync(
    'processing-status.json',
    JSON.stringify(statusData, null, 2)
  )
  console.log(
    `Status: ${status} - ${message}${progress ? ` (${progress}%)` : ''}`
  )
}

// Create frames directory if it doesn't exist
if (!fs.existsSync('frames')) {
  fs.mkdirSync('frames')
}

app.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════╗
║   Property Video Analysis Server      ║
║   Running on http://localhost:${PORT}     ║
╠════════════════════════════════════════╣
║   Endpoints:                           ║
║   • Upload: http://localhost:${PORT}      ║
║   • Viewer: http://localhost:${PORT}/viewer ║
╚════════════════════════════════════════╝
  `)
})
