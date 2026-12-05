'use client'

import { gsap } from 'gsap'
import { useGSAP } from '@gsap/react'
import { ScrollTrigger } from 'gsap/dist/ScrollTrigger'
import { SplitText } from 'gsap/dist/SplitText'
import { DrawSVGPlugin } from 'gsap/dist/DrawSVGPlugin'
import { MorphSVGPlugin } from 'gsap/dist/MorphSVGPlugin'
import { MotionPathPlugin } from 'gsap/dist/MotionPathPlugin'
import { Flip } from 'gsap/dist/Flip'
import { CustomEase } from 'gsap/dist/CustomEase'

gsap.registerPlugin(
  useGSAP,
  ScrollTrigger,
  SplitText,
  DrawSVGPlugin,
  MorphSVGPlugin,
  MotionPathPlugin,
  Flip,
  CustomEase,
)

export { gsap, useGSAP, ScrollTrigger, SplitText, Flip }
