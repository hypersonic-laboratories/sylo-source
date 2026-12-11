Pod::Spec.new do |s|
  s.name           = 'SyloKeep'
  s.version        = '0.0.0'
  s.summary        = 'Keeps the app running for a short trip to the background while a live view is on screen.'
  s.description    = s.summary
  s.license        = 'UNLICENSED'
  s.author         = 'Sylo'
  s.homepage       = 'https://sylo.im'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'UIKit'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
