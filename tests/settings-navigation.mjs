// Exercise both the narrow, collapsible admin menu and the desktop sidebar.
export async function openTab(page,id){
 await page.waitForSelector('#logout')
 if(await page.isVisible('#menuToggle')&&!await page.isVisible('#tab-'+id))await page.click('#menuToggle')
 await page.click('#tab-'+id)
}
