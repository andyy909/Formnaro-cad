on run argv
    set reportFile to POSIX file (item 1 of argv) as alias
    set reportAddress to "kontakt@formnaro.de"
    set reportSubject to "Formnaro macOS r3 – Testbericht"
    set reportBody to "Hallo Formnaro-Team," & return & return & "hier ist mein Testbericht für Formnaro macOS r3 als ZIP." & return & return & "Viele Grüße" & return & return

    with timeout of 45 seconds
        tell application id "com.apple.mail"
            set reportDraft to make new outgoing message with properties {subject:reportSubject, content:reportBody, visible:false}
            tell reportDraft
                make new to recipient at end of to recipients with properties {address:reportAddress}
                tell content
                    make new attachment with properties {file name:reportFile} at after the last paragraph
                end tell
            end tell
            set visible of reportDraft to true
            activate
        end tell
    end timeout
end run
