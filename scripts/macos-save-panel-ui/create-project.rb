require 'xcodeproj'
require 'json'
root = File.expand_path(ARGV.fetch(0))
app_path = File.expand_path(ARGV.fetch(1))
File.write(File.join(root, 'Settings.swift'), "let appBundlePath = #{app_path.to_json}\n")
project = Xcodeproj::Project.new(File.join(root, 'SavePanel.xcodeproj'))
target = project.new_target(:ui_test_bundle, 'SavePanelTests', :osx, '15.0')
target.add_file_references(%w[SavePanelTests.swift Settings.swift].map { |file| project.main_group.new_file(file) })
target.build_configurations.each do |config|
  config.build_settings.merge!({
    'GENERATE_INFOPLIST_FILE' => 'YES',
    'PRODUCT_BUNDLE_IDENTIFIER' => 'org.formnaro.qa.savepanel',
    'SWIFT_VERSION' => '5.0',
    'CODE_SIGN_IDENTITY' => '-',
    'CODE_SIGN_STYLE' => 'Manual',
    'ENABLE_APP_SANDBOX' => 'NO'
  })
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(target, false)
scheme.add_test_target(target)
scheme.save_as(project.path, 'SavePanelTests', true)
